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
    StressWeights,
)
from plans.course_resolver import schedule_course_to_item
from scraper.schedule import fetch_user_schedule

logger = logging.getLogger(__name__)

_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_DEFAULT_PLAN_NAME = "当前课表"

# (事件循环 id, 文件名) → asyncio.Lock，避免跨事件循环复用已绑定的锁
_locks: Dict[Tuple[int, str], asyncio.Lock] = {}


class PlanNotFoundError(LookupError):
    """计划不存在"""


class DuplicateItemError(ValueError):
    """同一计划中重复添加同一课程"""


class ItemNotFoundError(LookupError):
    """课程项不存在"""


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
    """由 config 构造默认设置（12 节作息 + 阈值 + 压力权重）。"""
    periods = [PeriodTime(**p) for p in settings.default_period_times]
    weights = StressWeights(**settings.default_stress_weights)
    return PlanSettings(
        periods=periods,
        sleep_wash_minutes=settings.default_sleep_wash_minutes,
        nap_sufficient_minutes=settings.default_nap_sufficient_minutes,
        stress_weights=weights,
    )


def _normalize_settings(raw) -> PlanSettings:
    if not raw:
        return default_settings()
    value = PlanSettings.model_validate(raw)
    if not value.periods:
        value = value.model_copy(
            update={"periods": default_settings().periods}
        )
    periods = sorted(value.periods, key=lambda p: p.period)
    return value.model_copy(update={"periods": periods})


def _empty_state() -> dict:
    return {"settings": default_settings(), "plans": []}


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
    }


def _serialize_state(state: dict) -> dict:
    return {
        "settings": state["settings"].model_dump(mode="json"),
        "plans": [p.model_dump(mode="json") for p in state["plans"]],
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
) -> Plan:
    name = (name or "").strip()
    if not name:
        raise ValueError("计划名称不能为空")
    plan = _build_plan(name, items)

    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        state["plans"].append(plan)
        await _save_state_unlocked(client_id, state)
    return plan


async def delete_plan(client_id: str, plan_id: str) -> bool:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        remaining = [p for p in state["plans"] if p.id != plan_id]
        if len(remaining) == len(state["plans"]):
            return False
        state["plans"] = remaining
        await _save_state_unlocked(client_id, state)
    return True


async def rename_plan(
    client_id: str, plan_id: str, name: str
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
                await _save_state_unlocked(client_id, state)
                return plan
    return None


async def duplicate_plan(client_id: str, plan_id: str) -> Optional[Plan]:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        source = next((p for p in state["plans"] if p.id == plan_id), None)
        if source is None:
            return None
        copy = _build_plan(
            f"{source.name} 副本",
            [item.model_copy(deep=True) for item in source.items],
        )
        state["plans"].append(copy)
        await _save_state_unlocked(client_id, state)
        return copy


# ── 课程项 ───────────────────────────────────────────────────


def _same_course(item: PlanItem, course_code: str, seq_code: str) -> bool:
    return item.course_code == course_code and item.seq_code == seq_code


async def add_item(client_id: str, plan_id: str, item: PlanItem) -> Plan:
    async with _lock_for(client_id):
        state = await _load_state_unlocked(client_id)
        plan = next((p for p in state["plans"] if p.id == plan_id), None)
        if plan is None:
            raise PlanNotFoundError(plan_id)
        if any(_same_course(i, item.course_code, item.seq_code) for i in plan.items):
            raise DuplicateItemError(
                f"{item.course_code}_{item.seq_code}"
            )
        plan.items.append(item)
        plan.updated_at = _now_iso()
        await _save_state_unlocked(client_id, state)
        return plan


async def remove_item(
    client_id: str, plan_id: str, course_code: str, seq_code: str
) -> Plan:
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
            raise ItemNotFoundError(f"{course_code}_{seq_code}")
        plan.items = remaining
        plan.updated_at = _now_iso()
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
) -> Plan:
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
            raise ItemNotFoundError(f"{course_code}_{seq_code}")
        if locked is not None:
            item.locked = locked
        if required is not None:
            item.required = required
        if forced is not None:
            item.forced = forced
        plan.updated_at = _now_iso()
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
        await _save_state_unlocked(client_id, state)
    return True, plan
