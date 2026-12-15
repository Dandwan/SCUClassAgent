"""AI 上游配置存储（任务 006 s3）。

按 ``client_id`` 隔离地把多个 OpenAI 兼容上游保存到项目外的单个 JSON 文件
（默认 ``~/.config/scu-course-tool/ai_providers.json``）。文件结构::

    {"version": 1, "clients": {"<sha256(client_id)[:32]>": {"providers": [...]}}}

设计要点：

- API Key 只保存 Fernet 密文（``api_key_ciphertext``）；对外模型
  :class:`AiProviderPublic` 只暴露 ``has_api_key``，永不返回明文或密文。
- 同一 client 仅一个上游 ``enabled``；``activate_provider`` 保证互斥。
- 写入使用同目录临时文件 + ``os.replace`` 原子替换，文件权限 ``0600``。
- 同一 client 一把 ``asyncio.Lock``，另有一把文件级锁保证共享文件跨 client 安全。
- 所有文件 IO 经 ``run_in_threadpool``，不阻塞事件循环。
- 损坏文件改名为 ``.corrupt-<ts>`` 后回退空状态，日志不包含配置内容。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool

from ai import crypto
from config import settings

logger = logging.getLogger(__name__)


# ── 数据契约 ─────────────────────────────────────────────────


def _clean_text(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    return value.strip()


def _clean_base_url(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip().rstrip("/")
    if not value:
        return value
    if not value.lower().startswith(("http://", "https://")):
        raise ValueError("base_url 必须以 http:// 或 https:// 开头")
    return value


class AiProviderCreate(BaseModel):
    """新建上游请求。API Key 仅用于加密落盘。"""

    name: str = Field(..., min_length=1, max_length=100, description="上游名称")
    base_url: str = Field(..., min_length=1, max_length=500, description="OpenAI 兼容基地址")
    model: str = Field(..., min_length=1, max_length=200, description="模型标识")
    api_key: Optional[str] = Field(
        None, max_length=4096, repr=False, description="API Key（仅加密落盘）"
    )

    @field_validator("name", "model")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("字段不能为空")
        return value

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, value: str) -> str:
        cleaned = _clean_base_url(value)
        if not cleaned:
            raise ValueError("base_url 不能为空")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def _strip_api_key(cls, value: Optional[str]) -> Optional[str]:
        return _clean_text(value)


class AiProviderUpdate(BaseModel):
    """更新上游请求；未提供的字段保持不变。"""

    name: Optional[str] = Field(None, min_length=1, max_length=100)
    base_url: Optional[str] = Field(None, min_length=1, max_length=500)
    model: Optional[str] = Field(None, min_length=1, max_length=200)
    api_key: Optional[str] = Field(None, max_length=4096, repr=False)

    @field_validator("name", "model")
    @classmethod
    def _strip_optional(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        value = value.strip()
        if not value:
            raise ValueError("字段不能为空")
        return value

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = _clean_base_url(value)
        if not cleaned:
            raise ValueError("base_url 不能为空")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def _strip_api_key(cls, value: Optional[str]) -> Optional[str]:
        return _clean_text(value)


class AiProviderPublic(BaseModel):
    """对外可见的上游模型：绝不包含明文或密文 Key。"""

    id: str
    name: str
    base_url: str
    model: str
    enabled: bool = False
    has_api_key: bool = False
    created_at: str = ""


class AiProviderTestRequest(BaseModel):
    """连接测试请求：可测试已保存上游，或测试一组临时配置。"""

    provider_id: Optional[str] = Field(None, description="已保存上游 id")
    base_url: Optional[str] = Field(None, max_length=500)
    model: Optional[str] = Field(None, max_length=200)
    api_key: Optional[str] = Field(None, max_length=4096, repr=False)

    @field_validator("base_url")
    @classmethod
    def _validate_base_url(cls, value: Optional[str]) -> Optional[str]:
        return _clean_base_url(value)

    @field_validator("model", "api_key")
    @classmethod
    def _strip_optional(cls, value: Optional[str]) -> Optional[str]:
        return _clean_text(value)


class AiProviderTestResult(BaseModel):
    """连接测试结果（不含 Key 或上游原始响应）。"""

    ok: bool
    supports_tools: bool
    status_code: Optional[int] = None
    message: str
    latency_ms: int = 0


@dataclass
class ActiveProvider:
    """内部使用：含解密后 API Key，禁止直接序列化到响应。

    ``repr`` 隐藏 ``api_key``，避免日志/调试意外输出。
    """

    id: str
    name: str
    base_url: str
    model: str
    api_key: Optional[str] = field(default=None, repr=False, compare=False)


# ── 异常 ─────────────────────────────────────────────────────


class ProviderNotFoundError(LookupError):
    """上游不存在。"""


class ProviderStorageError(RuntimeError):
    """上游配置读写失败。"""


# ── 并发锁 ───────────────────────────────────────────────────

# (事件循环 id, 锁名) → asyncio.Lock，避免跨事件循环复用已绑定的锁。
_locks: Dict[Tuple[int, str], asyncio.Lock] = {}


def _lock(name: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    key = (id(loop), name)
    lock = _locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _locks[key] = lock
    return lock


# ── 路径与状态 ───────────────────────────────────────────────


def _providers_path() -> Path:
    return Path(settings.ai_providers_file)


def _client_key(client_id: str) -> str:
    if not client_id:
        raise ValueError("client_id 不能为空")
    return hashlib.sha256(client_id.encode("utf-8")).hexdigest()[:32]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _empty_state() -> Dict[str, Any]:
    return {"version": 1, "clients": {}}


def _quarantine(path: Path) -> None:
    """把损坏文件改名保留，避免覆盖用户数据。"""
    target = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
    try:
        os.replace(path, target)
        logger.warning("AI providers file was corrupt; moved to %s", target)
    except OSError as exc:  # pragma: no cover - 极端 IO 失败
        logger.warning("AI providers file is corrupt and could not be moved: %s", exc)


def _read_state(path: Path) -> Dict[str, Any]:
    if not path.exists():
        return _empty_state()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        _quarantine(path)
        return _empty_state()
    if not isinstance(data, dict):
        _quarantine(path)
        return _empty_state()
    clients = data.get("clients")
    if not isinstance(clients, dict):
        data["clients"] = {}
    return data


def _write_state(path: Path, state: Dict[str, Any]) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd, tmp_name = tempfile.mkstemp(
            prefix=".ai_providers.", dir=str(path.parent)
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(state, handle, ensure_ascii=False, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, path)
            os.chmod(path, 0o600)
        except OSError:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
    except OSError as exc:
        raise ProviderStorageError("无法写入上游配置文件") from exc


def _client_bucket(state: Dict[str, Any], key: str) -> Dict[str, Any]:
    clients = state.setdefault("clients", {})
    bucket = clients.get(key)
    if not isinstance(bucket, dict):
        bucket = {}
        clients[key] = bucket
    providers = bucket.get("providers")
    if not isinstance(providers, list):
        bucket["providers"] = []
    return bucket


def _records(state: Dict[str, Any], key: str) -> List[Dict[str, Any]]:
    bucket = state.get("clients", {}).get(key)
    if not isinstance(bucket, dict):
        return []
    raw = bucket.get("providers")
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict)]


def _find(items: List[Dict[str, Any]], provider_id: str) -> Dict[str, Any]:
    for item in items:
        if item.get("id") == provider_id:
            return item
    raise ProviderNotFoundError("上游不存在")


def _public(record: Dict[str, Any]) -> AiProviderPublic:
    return AiProviderPublic(
        id=str(record.get("id", "")),
        name=str(record.get("name", "")),
        base_url=str(record.get("base_url", "")),
        model=str(record.get("model", "")),
        enabled=bool(record.get("enabled", False)),
        has_api_key=bool(record.get("api_key_ciphertext")),
        created_at=str(record.get("created_at", "")),
    )


def _to_active(record: Dict[str, Any]) -> ActiveProvider:
    api_key = None
    ciphertext = record.get("api_key_ciphertext")
    if ciphertext:
        api_key = crypto.decrypt_secret(str(ciphertext))
    return ActiveProvider(
        id=str(record.get("id", "")),
        name=str(record.get("name", "")),
        base_url=str(record.get("base_url", "")),
        model=str(record.get("model", "")),
        api_key=api_key,
    )


# ── 读改写原语 ───────────────────────────────────────────────


async def _read_records(client_id: str) -> List[Dict[str, Any]]:
    path = _providers_path()
    key = _client_key(client_id)
    async with _lock(f"client:{key}"):
        async with _lock(f"file:{path}"):
            state = await run_in_threadpool(_read_state, path)
            return _records(state, key)


async def _mutate(client_id: str, mutator):
    path = _providers_path()
    key = _client_key(client_id)

    def _apply(state: Dict[str, Any]):
        bucket = _client_bucket(state, key)
        return mutator(bucket["providers"])

    async with _lock(f"client:{key}"):
        async with _lock(f"file:{path}"):
            state = await run_in_threadpool(_read_state, path)
            result = _apply(state)
            await run_in_threadpool(_write_state, path, state)
            return result


# ── 业务操作 ─────────────────────────────────────────────────


async def list_providers(client_id: str) -> List[AiProviderPublic]:
    """返回当前 client 的全部上游（已脱敏）。"""
    records = await _read_records(client_id)
    return [_public(record) for record in records]


async def create_provider(
    client_id: str, payload: AiProviderCreate
) -> AiProviderPublic:
    """新建上游；API Key 若提供则加密落盘。"""
    ciphertext = (
        crypto.encrypt_secret(payload.api_key) if payload.api_key else None
    )
    record = {
        "id": uuid.uuid4().hex,
        "name": payload.name,
        "base_url": payload.base_url,
        "model": payload.model,
        "api_key_ciphertext": ciphertext,
        "enabled": False,
        "created_at": _now(),
        "updated_at": _now(),
    }

    def _mutate_items(items: List[Dict[str, Any]]):
        items.append(record)
        return record

    await _mutate(client_id, _mutate_items)
    return _public(record)


async def update_provider(
    client_id: str, provider_id: str, payload: AiProviderUpdate
) -> AiProviderPublic:
    """更新上游字段；``api_key`` 提供时替换，空字符串表示清除。"""
    fields = payload.model_dump(exclude_unset=True)
    updates: Dict[str, Any] = {}
    for name in ("name", "base_url", "model"):
        if name in fields and fields[name] is not None:
            updates[name] = fields[name]
    key_changed = "api_key" in fields
    if key_changed:
        raw_key = fields.get("api_key")
        updates["api_key_ciphertext"] = (
            crypto.encrypt_secret(raw_key) if raw_key else None
        )

    def _mutate_items(items: List[Dict[str, Any]]):
        record = _find(items, provider_id)
        record.update(updates)
        record["updated_at"] = _now()
        return record

    record = await _mutate(client_id, _mutate_items)
    return _public(record)


async def delete_provider(client_id: str, provider_id: str) -> bool:
    """删除上游；若删除的是 active，则允许 client 暂时没有 active。"""

    def _mutate_items(items: List[Dict[str, Any]]):
        for index, record in enumerate(items):
            if record.get("id") == provider_id:
                items.pop(index)
                return True
        raise ProviderNotFoundError("上游不存在")

    return await _mutate(client_id, _mutate_items)


async def activate_provider(
    client_id: str, provider_id: str
) -> AiProviderPublic:
    """启用指定上游，并关闭同 client 的其他上游。"""

    def _mutate_items(items: List[Dict[str, Any]]):
        target = _find(items, provider_id)
        for record in items:
            record["enabled"] = record is target
        target["updated_at"] = _now()
        return target

    record = await _mutate(client_id, _mutate_items)
    return _public(record)


async def get_active_provider(client_id: str) -> Optional[ActiveProvider]:
    """返回当前启用的上游（含解密后的 Key）；仅供 Agent 内部使用。

    返回对象 ``repr`` 不包含 Key，且不得直接作为 API 响应。
    """
    for record in await _read_records(client_id):
        if record.get("enabled"):
            return _to_active(record)
    return None


async def get_provider_config(
    client_id: str, provider_id: str
) -> ActiveProvider:
    """返回指定上游（含解密后的 Key）；仅供连接测试等内部流程使用。"""
    for record in await _read_records(client_id):
        if record.get("id") == provider_id:
            return _to_active(record)
    raise ProviderNotFoundError("上游不存在")
