"""评价数据单例状态：启用开关、zip 导入、删除与状态汇总。

数据布局（均在项目外）：

- `RATINGS_DIR/data/`：导入后校验通过的 manifest 与三个 jsonl。
- `RATINGS_DIR` 同级 `ratings.json`：启用开关与数据版本/导入时间。

导入流程：限制 zip 大小 → 校验压缩包条目（白名单、拒绝路径穿越/绝对路径/
符号链接）→ 解压到 `RATINGS_DIR` 下的临时目录 → `loader.load_from_dir` 校验
schema/行数/sha256 → 原子替换 `data/` → 写入启用状态。任一步失败都删除临时
目录并保留旧数据；替换后写状态失败会回滚旧目录。删除只删本机导入的数据。
"""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
import tempfile
import threading
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Dict, Optional

from config import settings
from ratings import loader

logger = logging.getLogger(__name__)

# 允许出现在导入 zip 根目录的文件（恰好这四个，不允许多也不允许少）。
ALLOWED_FILES = frozenset({
    "manifest.json",
    "teachers.jsonl",
    "courses.jsonl",
    "evaluations.jsonl",
})

# 解压后总大小安全上限，避免 zip 炸弹；正常成品约 40 MB。
_MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024

_STATE_FILENAME = "ratings.json"


class RatingsImportError(RuntimeError):
    """导入请求不合法、zip 损坏或数据校验失败。"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    if info.create_system != 3:
        return False
    return (info.external_attr >> 16) & 0o170000 == 0o120000


class RatingsStore:
    """评价数据单例状态。所有公共方法线程安全。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._data: Optional[loader.RatingsData] = None
        self._error: Optional[str] = None

    # ── 路径 ─────────────────────────────────────────────────

    def base_dir(self) -> Path:
        return Path(settings.RATINGS_DIR)

    def data_dir(self) -> Path:
        return self.base_dir() / "data"

    def state_path(self) -> Path:
        return self.base_dir().parent / _STATE_FILENAME

    # ── 状态文件 ─────────────────────────────────────────────

    def _read_state(self) -> Dict:
        path = self.state_path()
        try:
            if not path.is_file():
                return {"enabled": False}
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            logger.warning("读取评价启用状态失败：%s", exc)
            return {"enabled": False}
        if not isinstance(raw, dict):
            return {"enabled": False}
        return raw

    def _write_state(self, state: Dict) -> None:
        path = self.state_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.tmp-{uuid.uuid4().hex}")
        try:
            tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            os.replace(tmp, path)
        finally:
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass

    # ── 数据状态 ─────────────────────────────────────────────

    def data_present(self) -> bool:
        data_dir = self.data_dir()
        return all((data_dir / name).is_file() for name in ALLOWED_FILES)

    def is_enabled(self) -> bool:
        return bool(self._read_state().get("enabled")) and self.data_present()

    def reset(self) -> None:
        """清空内存缓存（测试用；不删除磁盘数据）。"""
        with self._lock:
            self._data = None
            self._error = None

    def get_data(self) -> Optional[loader.RatingsData]:
        """惰性加载并返回索引；未启用或校验失败返回 None。"""
        with self._lock:
            if not self.is_enabled():
                return None
            if self._data is not None:
                return self._data
            try:
                self._data = loader.load_from_dir(self.data_dir())
                self._error = None
            except loader.RatingsLoadError as exc:
                self._error = str(exc)
                logger.warning("评价数据加载失败：%s", exc)
                return None
            return self._data

    def status(self) -> Dict:
        """返回是否启用、数据版本、统计与导入时间。"""
        with self._lock:
            state = self._read_state()
            present = self.data_present()
            counts = {"teachers": 0, "courses": 0, "evaluations": 0}
            schema_version = None
            generated_at = None
            source = ""
            error = None

            if present:
                try:
                    manifest = loader.read_manifest(self.data_dir())
                    raw_counts = manifest.get("counts") or {}
                    counts = {
                        key: int(raw_counts.get(key, 0) or 0)
                        for key in counts
                    }
                    schema_version = manifest.get("schema_version")
                    generated_at = manifest.get("generated_at")
                    source = str(manifest.get("source") or "")
                except loader.RatingsLoadError as exc:
                    present = False
                    error = f"评价数据无法读取：{exc}"

            enabled = bool(state.get("enabled")) and present
            imported_at = state.get("imported_at") if present else None
            return {
                "enabled": enabled,
                "data_present": present,
                "schema_version": schema_version if present else None,
                "generated_at": generated_at if present else None,
                "imported_at": imported_at,
                "source": source if present else "",
                "counts": counts if present else {
                    "teachers": 0, "courses": 0, "evaluations": 0,
                },
                "error": error,
            }

    # ── zip 导入 ─────────────────────────────────────────────

    def _validate_zip(self, content: bytes) -> list[zipfile.ZipInfo]:
        max_bytes = max(0, int(settings.RATINGS_MAX_ZIP_MB)) * 1024 * 1024
        if len(content) > max_bytes:
            raise RatingsImportError(
                f"zip 超过大小限制（{settings.RATINGS_MAX_ZIP_MB} MB）"
            )
        try:
            archive = zipfile.ZipFile(io.BytesIO(content))
        except zipfile.BadZipFile as exc:
            raise RatingsImportError("zip 文件已损坏或格式不正确") from exc

        with archive:
            infos = archive.infolist()
            names = [info.filename for info in infos]

            if len(names) != len(set(names)):
                raise RatingsImportError("zip 中存在重复文件名")

            for name in names:
                pure = PurePosixPath(name)
                if pure.is_absolute() or ".." in pure.parts or "\\" in name:
                    raise RatingsImportError(f"zip 条目包含非法路径：{name}")
                if "/" in name or name not in ALLOWED_FILES:
                    raise RatingsImportError(
                        "zip 只允许 manifest.json、teachers.jsonl、"
                        "courses.jsonl、evaluations.jsonl 四个文件"
                    )

            for info in infos:
                if info.is_dir():
                    raise RatingsImportError(f"zip 条目不能是目录：{info.filename}")
                if _is_symlink(info):
                    raise RatingsImportError(
                        f"zip 条目不能是符号链接：{info.filename}"
                    )

            missing = ALLOWED_FILES - set(names)
            if missing:
                raise RatingsImportError(
                    "zip 缺少文件：" + "、".join(sorted(missing))
                )

            total = sum(info.file_size for info in infos)
            if total > _MAX_UNCOMPRESSED_BYTES:
                raise RatingsImportError("zip 解压后体积超过安全上限")

            return infos

    def _extract(self, content: bytes) -> Path:
        infos = self._validate_zip(content)
        base = self.base_dir()
        base.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".import-", dir=str(base)))
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                for info in infos:
                    try:
                        payload = archive.read(info)
                    except (zipfile.BadZipFile, OSError, RuntimeError) as exc:
                        raise RatingsImportError(
                            f"解压 {info.filename} 失败：{exc}"
                        ) from exc
                    target = staging / info.filename
                    target.write_bytes(payload)
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        return staging

    def import_zip(self, content: bytes) -> Dict:
        """校验并原子安装 zip，成功后自动启用。失败不影响旧数据。"""
        with self._lock:
            staging = self._extract(content)
            try:
                data = loader.load_from_dir(staging)
            except loader.RatingsLoadError as exc:
                shutil.rmtree(staging, ignore_errors=True)
                raise RatingsImportError(f"评价数据校验失败：{exc}") from exc

            base = self.base_dir()
            target = self.data_dir()
            backup: Optional[Path] = None

            try:
                if target.exists():
                    backup = base / f".backup-{uuid.uuid4().hex}"
                    os.replace(target, backup)
                try:
                    os.replace(staging, target)
                    state = {
                        "enabled": True,
                        "schema_version": data.schema_version,
                        "generated_at": data.generated_at,
                        "imported_at": _utc_now(),
                        "source": data.source,
                    }
                    self._write_state(state)
                except BaseException:
                    if target.exists():
                        shutil.rmtree(target, ignore_errors=True)
                    if backup is not None and backup.exists():
                        os.replace(backup, target)
                    raise
            except RatingsImportError:
                raise
            except OSError as exc:
                raise RatingsImportError(f"安装评价数据失败：{exc}") from exc
            finally:
                if staging.exists():
                    shutil.rmtree(staging, ignore_errors=True)

            if backup is not None:
                shutil.rmtree(backup, ignore_errors=True)

            self._data = data
            self._error = None
            return self.status()

    # ── 启用 / 删除 ──────────────────────────────────────────

    def set_enabled(self, enabled: bool) -> Dict:
        with self._lock:
            state = self._read_state()
            if enabled:
                if not self.data_present():
                    raise RatingsImportError("尚未导入评价数据")
                try:
                    data = loader.load_from_dir(self.data_dir())
                except loader.RatingsLoadError as exc:
                    raise RatingsImportError(
                        f"评价数据校验失败：{exc}"
                    ) from exc
                self._data = data
                self._error = None
                state.setdefault("schema_version", data.schema_version)
                state.setdefault("generated_at", data.generated_at)
                state.setdefault("source", data.source)
            state["enabled"] = bool(enabled)
            self._write_state(state)
            return self.status()

    def delete(self) -> Dict:
        """删除本机导入的数据与启用状态；可重复调用。"""
        with self._lock:
            data_dir = self.data_dir()
            if data_dir.exists():
                if data_dir.is_dir() and not data_dir.is_symlink():
                    shutil.rmtree(data_dir)
                else:
                    data_dir.unlink()
            state_path = self.state_path()
            try:
                state_path.unlink()
            except FileNotFoundError:
                pass
            except OSError as exc:
                logger.warning("删除评价启用状态失败：%s", exc)
            self._data = None
            self._error = None
            return self.status()


_store = RatingsStore()


def get_store() -> RatingsStore:
    return _store
