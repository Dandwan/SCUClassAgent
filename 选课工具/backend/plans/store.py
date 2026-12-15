"""
模拟课表持久化

按客户端隔离地把计划数据落盘到项目外的运行数据目录：
  ~/.cache/scu-course-tool/plans/<sha256(client_id)[:32]>.json
文件结构：{"settings": {...}, "plans": [...]}

设计要点：
- 文件名为哈希，不包含客户端标识或个人信息。
- 原子写入（临时文件 + os.replace），每个 client 一把 asyncio.Lock 串行化读写。
- 损坏 JSON 改名保留为 ``.corrupt-<ts>`` 后回退空状态。
- 所有文件 IO 通过 ``run_in_threadpool`` 执行，不阻塞事件循环。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from starlette.concurrency import run_in_threadpool

from config import settings
from models.schemas import (
    PeriodTime,
    Plan,
    PlanItem,
    PlanSettings,
    PlanSummary,
    PlanVersionDetail,
    PlanVersionSummary,
    StressWeights,
)
from plans.course_resolver import schedule_course_to_item
from scraper.schedule import fetch_user_schedule

logger = logging.getLogger(__name__)

_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_DEFAULT_PLAN_NAME = "当前课表"

# 每个计划保留的最近版本数（含首次创建），由配置统一提供（默认 50）。
MAX_VERSIONS = settings.plan_version_limit

# (事件循环 id, 文件名) → asyncio.Lock，避免跨事件循环复用已绑定的锁
_locks: Dict[Tuple[int, str], asyncio.Lock] = {}


class PlanNotFoundError(LookupError):
    """计划不存在"""


class DuplicateItemError(ValueError):
    """同一计划中重复添加同一课程"""


class ItemNotFoundError(LookupError):
    """课程项不存在"""


class VersionNotFoundError(LookupError):
    """计划版本不存在"""


# ── 客户端标识 ────────────────────────────────────────────────


def get_session_id(request) -> str:
    """
    获取浏览器会话 id；缺失时生成并写回 session（与现有代理路由行为一致）。
    """
    session_id = request.session.get("sid")
    if not session_id:
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id
    return session_id


def get_client_id(request) -> str:
    """
    优先使用 X-Client-Id 请求头（合法格式），否则回退浏览器会话 id。
    """
    raw = request.headers.get("X-Client-Id")
    if raw and _CLIENT_ID_RE.fullmatch(raw):
        return raw
    return get_session_id(request)


# ── 路径与序列化 ──────────────────────────────────────────────


def _store_dir() -> Path:
    return Path(settings.plan_store_dir).expanduser()


def _state_path(client_id: str) -> Path:
    digest = hashlib.sha256(client_id.encode("utf-8")).hexdigest()[:32]
    return _store_dir() / f"{digest}.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_settings() -> PlanSettings:
    """由 config 构造默认设置（作息 + 内部阈值 + 基本要求默认值）。"""
    periods = [PeriodTime(**p) for p in settings.default_period_times]
    weights = StressWeights(**settings.default_stress_weights)
    return PlanSettings(
        periods=periods,
        sleep_wash_minutes=settings.default_sleep_wash_minutes,
        nap_sufficient_minutes=settings.default_nap_sufficient_minutes,
        stress_weights=weights,
        campus_transfer_minutes=settings.default_campus_transfer_minutes,
        required_courses=list(settings.default_required_courses),
        preferred_tags=list(settings.default_preferred_tags),
        avoid_tags=list(settings.default_avoid_tags),
        interest_directions=list(settings.default_interest_directions),
        disinterest_directions=list(settings.default_disinterest_directions),
        extra_notes=settings.default_extra_notes,
    )


def _normalize_settings(raw) -> PlanSettings:
    """兼容旧设置 JSON：缺失的新字段由默认设置补齐，用户显式填写保持原值。"""
    if not raw:
        return default_settings()
    if isinstance(raw, dict):
        merged = default_settings().model_dump(mode="python")
        merged.update(raw)
        value = PlanSettings.model_validate(merged)
    else:
        value = PlanSettings.model_validate(raw)
    if not value.periods:
        value = value.model_copy(
            update={"periods": default_settings().periods}
        )
    periods = sorted(value.periods, key=lambda p: p.period)
    return value.model_copy(update={"periods": periods})


def _empty_state() -> dict:
    return {"settings": default_settings(), "plans": [], "history": {}}


def _parse_history(raw_history, plans: List[Plan]) -> Dict[str, List[PlanVersionDetail]]:
    """
    宽松解析版本历史：任何损坏只丢弃对应计划的历史，不影响计划主体。
    """
    if not isinstance(raw_history, dict):
        if raw_history:
            logger.warning("Corrupt plan history (not an object), ignoring")
        return {}

    history: Dict[str, List[PlanVersionDetail]] = {}
    for plan in plans:
        raw_versions = raw_history.get(plan.id)
        if not raw_versions:
            continue
        if not isinstance(raw_versions, list):
            logger.warning("Corrupt history for plan %s (not a list), ignoring", plan.id)
            continue
        try:
            versions = [PlanVersionDetail.model_validate(v) for v in raw_versions]
        except Exception as exc:
            logger.warning("Corrupt history for plan %s (%s), ignoring", plan.id, exc)
            continue
        # 只保留与计划 ID 一致且未超上限的版本，避免与其他计划串档。
        versions = [v for v in versions if v.plan.id == plan.id]
        history[plan.id] = versions[-MAX_VERSIONS:]
    return history


def _parse_state(data) -> dict:
    if not isinstance(data, dict):
        raise ValueError("state 顶层不是对象")
    raw_plans = data.get("plans") or []
    if not isinstance(raw_plans, list):
        raise ValueError("plans 不是数组")
    plans = [Plan.model_validate(p) for p in raw_plans]
    return {
        "settings": _normalize_settings(data.get("settings")),
        "plans": plans,
        "history": _parse_history(data.get("history"), plans),
    }


def _serialize_state(state: dict) -> dict:
    history = state.get("history") or {}
    return {
        "settings": state["settings"].model_dump(mode="json"),
        "plans": [p.model_dump(mode="json") for p in state["plans"]],
        "history": {
            plan_id: [v.model_dump(mode="json") for v in versions]
            for plan_id, versions in history.items()
            if versions
        },
    }


# ── 同步 IO（在线程池中执行） ─────────────────────────────────


def _read_text(path: Path) -> Optional[str]:
    if not path.exists():
        return None
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def _write_atomic(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=f"{path.name}.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _quarantine(path: Path) -> None:
    ts = int(time.time() * 1000)
    target = path.with_name(f"{path.name}.corrupt-{ts}")
    try:
        os.replace(path, target)
    except OSError as exc:  # pragma: no cover - 极端文件系统错误
        logger.warning("Failed to quarantine corrupt plan file %s: %s", path, exc)


# ── 锁与读写 ──────────────────────────────────────────────────


def _lock_for(client_id: str) -> asyncio.Lock:
    key = (id(asyncio.get_running_loop()), _state_path(client_id).name)
    lock = _locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _locks[key] = lock
    return lock


async def _load_state_unlocked(client_id: str) -> dict:
    path = _state_path(client_id)
    try:
        raw = await run_in_threadpool(_read_text, path)
    except OSError as exc:
        logger.warning("Failed to read plan file %s: %s", path, exc)
        return _empty_state()

    if raw is None:
        return _empty_state()

    try:
        return _parse_state(json.loads(raw))
    except Exception as exc:
        logger.warning("Corrupt plan file %s (%s), quarantining", path, exc)
        await run_in_threadpool(_quarantine, path)
        return _empty_state()


async def _save_state_unlocked(client_id: str, state: dict) -> None:
    path = _state_path(client_id)
    await run_in_threadpool(_write_atomic, path, _serialize_state(state))


async def load_state(client_id: str) -> dict:
    """读取客户端计划状态（内部形态：settings 为 PlanSettings，plans 为 Plan 列表）。"""
    async with _lock_for(client_id):
        return await _load_state_unlocked(client_id)


async def save_state(client_id: str, state: dict) -> None:
    """覆盖保存客户端计划状态（调用方须传入内部形态）。"""
    async with _lock_for(client_id):
        await _save_state_unlocked(client_id, state)


# ── 计划 CRUD ────────────────────────────────────────────────


def _build_plan(name: str, items: Optional[List[PlanItem]] = None) -> Plan:
    now = _now_iso()
    return Plan(
        id=uuid.uuid4().hex,
        name=name,
        items=list(items or []),
        created_at=now,
        updated_at=now,
    )


def _summarize(plan: Plan) -> PlanSummary:
    return PlanSummary(
        id=plan.id,
        name=plan.name,
        item_count=len(plan.items),
        total_credit=round(sum(i.credit for i in plan.items), 2),
        updated_at=plan.updated_at,
    )


# ── 版本快照 ──────────────────────────────────────────────────


def _record_version(
    state: dict, plan: Plan, source: str, label: str
) -> PlanVersionDetail:
    """在内存状态中追加变更后的快照并裁剪到上限（调用方须已持有锁）。"""
    version = PlanVersionDetail(
        version_id=uuid.uuid4().hex,
        created_at=_now_iso(),
        source=source,
        label=label,
        item_count=len(plan.items),
        total_credit=round(sum(i.credit for i in plan.items), 2),
        plan=plan.model_copy(deep=True),
    )
    history = state.setdefault("history", {})
    versions = history.setdefault(plan.id, [])
    versions.append(version)
    if len(versions) > MAX_VERSIONS:
        del versions[: len(versions) - MAX_VERSIONS]
    return version


def _summarize_version(version: PlanVersionDetail) -> PlanVersionSummary:
    return PlanVersionSummary(
        version_id=version.version_id,
        created_at=version.created_at,
        source=version.source,
        label=version.label,
        item_count=version.item_count,
        total_credit=version.total_credit,
    )


async def list_plans(client_id: str) -> List[PlanSummary]:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
    summaries = [_summarize(p) for p in state["plans"]]
    summaries.sort(key=lambda s: s.updated_at, reverse=True)
    return summaries


async def get_plan(client_id: str, plan_id: str) -> Optional[Plan]:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
    for plan in state["plans"]:
        if plan.id == plan_id:
            return plan
    return None


async def create_plan(
    client_id: str,
    name: str,
    items: Optional[List[PlanItem]] = None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    name = (name or "").strip()
    if not name:
        raise ValueError("计划名称不能为空")
    plan = _build_plan(name, items)

    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        state["plans"].append(plan)
        _record_version(state, plan, source, label or "创建计划")
        await _save_state_unlocked(client_id, state)
    return plan


async def delete_plan(client_id: str, plan_id: str) -> bool:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        remaining = [p for p in state["plans"] if p.id != plan_id]
        if len(remaining) == len(state["plans"]):
            return False
        state["plans"] = remaining
        (state.get("history") or {}).pop(plan_id, None)
        await _save_state_unlocked(client_id, state)
    return True


async def rename_plan(
    client_id: str,
    plan_id: str,
    name: str,
    source: str = "manual",
    label: str = "",
) -> Optional[Plan]:
    name = (name or "").strip()
    if not name:
        raise ValueError("计划名称不能为空")

    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        for plan in state["plans"]:
            if plan.id == plan_id:
                plan.name = name
                plan.updated_at = _now_iso()
                _record_version(
                    state, plan, source, label or f"重命名计划：{name}"
                )
                await _save_state_unlocked(client_id, state)
                return plan
    return None


async def duplicate_plan(
    client_id: str,
    plan_id: str,
    source: str = "manual",
    label: str = "",
) -> Optional[Plan]:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        original = next((p for p in state["plans"] if p.id == plan_id), None)
        if original is None:
            return None
        copy = _build_plan(
            f"{original.name} 副本",
            [item.model_copy(deep=True) for item in original.items],
        )
        state["plans"].append(copy)
        _record_version(
            state, copy, source, label or f"复制自计划 {original.name}"
        )
        await _save_state_unlocked(client_id, state)
        return copy


# ── 课程项 ───────────────────────────────────────────────────


def _same_course(item: PlanItem, course_code: str, seq_code: str) -> bool:
    return item.course_code == course_code and item.seq_code == seq_code


async def add_item(
    client_id: str,
    plan_id: str,
    item: PlanItem,
    source: str = "manual",
    label: str = "",
) -> Plan:
    ident = f"{item.course_code}_{item.seq_code}"
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        if any(_same_course(i, item.course_code, item.seq_code) for i in plan.items):
            raise DuplicateItemError(ident)
        plan.items.append(item)
        plan.updated_at = _now_iso()
        _record_version(state, plan, source, label or f"添加课程 {ident}")
        await _save_state_unlocked(client_id, state)
        return plan


async def add_items(
    client_id: str,
    plan_id: str,
    items: List[PlanItem],
    replace: bool = False,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """原子批量加课；``replace=True`` 时整体替换计划课程（单次快照）。"""
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)

        if replace:
            plan.items = [item.model_copy(deep=True) for item in items]
        else:
            seen = {(i.course_code, i.seq_code) for i in plan.items}
            for item in items:
                key = (item.course_code, item.seq_code)
                if key in seen:
                    raise DuplicateItemError(f"{key[0]}_{key[1]}")
                seen.add(key)
            plan.items.extend(item.model_copy(deep=True) for item in items)

        plan.updated_at = _now_iso()
        default_label = (
            f"替换为 {len(items)} 门课程"
            if replace
            else f"批量添加 {len(items)} 门课程"
        )
        _record_version(state, plan, source, label or default_label)
        await _save_state_unlocked(client_id, state)
        return plan


async def remove_item(
    client_id: str,
    plan_id: str,
    course_code: str,
    seq_code: str,
    source: str = "manual",
    label: str = "",
) -> Plan:
    ident = f"{course_code}_{seq_code}"
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        remaining = [
            i for i in plan.items
            if not _same_course(i, course_code, seq_code)
        ]
        if len(remaining) == len(plan.items):
            raise ItemNotFoundError(ident)
        plan.items = remaining
        plan.updated_at = _now_iso()
        _record_version(state, plan, source, label or f"移除课程 {ident}")
        await _save_state_unlocked(client_id, state)
        return plan


async def remove_items(
    client_id: str,
    plan_id: str,
    identifiers: List[Tuple[str, str]],
    source: str = "manual",
    label: str = "",
) -> Plan:
    """原子批量删课；未匹配任何课程时抛 ``ItemNotFoundError``（单次快照）。"""
    keys = {(code, seq) for code, seq in identifiers}
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        remaining = [
            i for i in plan.items
            if (i.course_code, i.seq_code) not in keys
        ]
        removed = len(plan.items) - len(remaining)
        if removed == 0:
            raise ItemNotFoundError("批量删除未匹配任何课程")
        plan.items = remaining
        plan.updated_at = _now_iso()
        _record_version(
            state, plan, source, label or f"批量移除 {removed} 门课程"
        )
        await _save_state_unlocked(client_id, state)
        return plan


async def replace_item(
    client_id: str,
    plan_id: str,
    old_course_code: str,
    old_seq_code: str,
    new_item: PlanItem,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """原子替换一门课程（保持位置，单次快照）。"""
    old_ident = f"{old_course_code}_{old_seq_code}"
    new_ident = f"{new_item.course_code}_{new_item.seq_code}"
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        index = next(
            (
                idx for idx, item in enumerate(plan.items)
                if _same_course(item, old_course_code, old_seq_code)
            ),
            None,
        )
        if index is None:
            raise ItemNotFoundError(old_ident)
        if any(
            _same_course(item, new_item.course_code, new_item.seq_code)
            for idx, item in enumerate(plan.items)
            if idx != index
        ):
            raise DuplicateItemError(new_ident)
        plan.items[index] = new_item.model_copy(deep=True)
        plan.updated_at = _now_iso()
        _record_version(
            state, plan, source, label or f"替换课程 {old_ident} → {new_ident}"
        )
        await _save_state_unlocked(client_id, state)
        return plan


async def patch_item(
    client_id: str,
    plan_id: str,
    course_code: str,
    seq_code: str,
    locked: Optional[bool] = None,
    required: Optional[bool] = None,
    forced: Optional[bool] = None,
    prefab: Optional[bool] = None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    ident = f"{course_code}_{seq_code}"
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        item = next(
            (i for i in plan.items if _same_course(i, course_code, seq_code)),
            None,
        )
        if item is None:
            raise ItemNotFoundError(ident)
        if locked is not None:
            item.locked = locked
        if required is not None:
            item.required = required
        if forced is not None:
            item.forced = forced
        if prefab is not None:
            item.prefab = prefab
        plan.updated_at = _now_iso()
        _record_version(state, plan, source, label or f"更新课程 {ident}")
        await _save_state_unlocked(client_id, state)
        return plan


# ── 设置 ─────────────────────────────────────────────────────


async def get_settings(client_id: str) -> PlanSettings:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
    return state["settings"]


async def save_settings(client_id: str, value: PlanSettings) -> PlanSettings:
    normalized = _normalize_settings(value.model_dump(mode="json"))
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        state["settings"] = normalized
        await _save_state_unlocked(client_id, state)
    return normalized


# ── 首次进入预置「当前课表」 ─────────────────────────────────


def _unique_schedule_items(courses) -> List[PlanItem]:
    """按 (course_code, seq_code) 去重真实课表，避免重复课程项。"""
    seen = set()
    items: List[PlanItem] = []
    for course in courses:
        key = (course.course_code, course.seq_code)
        if key in seen:
            continue
        seen.add(key)
        items.append(schedule_course_to_item(course))
    return items


async def ensure_default_plan(
    client_id: str,
    client=None,
) -> Tuple[bool, Optional[Plan]]:
    """
    幂等地为无任何计划的客户端生成名为「当前课表」的计划。

    仅在客户端当前没有任何计划时尝试；未登录（client 为 None）、
    课表为空时不写空计划。返回 (是否创建, 计划)。
    """
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        if state["plans"]:
            return False, None

    if client is None:
        return False, None

    try:
        courses = await fetch_user_schedule(client)
    except Exception as exc:
        logger.warning("ensure_default_plan: failed to fetch schedule: %s", exc)
        return False, None

    items = _unique_schedule_items(courses)
    if not items:
        return False, None

    plan = _build_plan(_DEFAULT_PLAN_NAME, items)

    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        if state["plans"]:
            # 并发请求已生成，保持幂等
            return False, None
        state["plans"].append(plan)
        _record_version(state, plan, "manual", "从真实课表创建当前课表")
        await _save_state_unlocked(client_id, state)
    return True, plan


# ── 版本历史 ─────────────────────────────────────────────────


async def list_versions(
    client_id: str, plan_id: str
) -> List[PlanVersionSummary]:
    """返回计划版本摘要列表（按时间倒序，最新在前）。"""
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        if not any(p.id == plan_id for p in state["plans"]):
            raise PlanNotFoundError(plan_id)
        versions = list((state.get("history") or {}).get(plan_id, []))
    return [_summarize_version(v) for v in reversed(versions)]


async def get_version(
    client_id: str, plan_id: str, version_id: str
) -> PlanVersionDetail:
    """返回单个版本的完整快照。"""
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        if not any(p.id == plan_id for p in state["plans"]):
            raise PlanNotFoundError(plan_id)
        versions = (state.get("history") or {}).get(plan_id, [])
        version = next(
            (v for v in versions if v.version_id == version_id), None
        )
    if version is None:
        raise VersionNotFoundError(version_id)
    return version


async def restore_version(
    client_id: str,
    plan_id: str,
    version_id: str,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """
    把计划恢复到指定版本；恢复本身生成一条新版本，避免历史断裂。
    """
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        versions = (state.get("history") or {}).get(plan_id, [])
        version = next(
            (v for v in versions if v.version_id == version_id), None
        )
        if version is None:
            raise VersionNotFoundError(version_id)

        snapshot = version.plan
        plan.name = snapshot.name
        plan.items = [item.model_copy(deep=True) for item in snapshot.items]
        plan.updated_at = _now_iso()
        _record_version(
            state,
            plan,
            source,
            label or f"回滚到版本 {version_id[:8]}",
        )
        await _save_state_unlocked(client_id, state)
        return plan
