"""
通用工具服务层（任务 006 s1）

面向「查询 / 预览 / 批量操作 / 指标 / 优化」的纯服务函数，不依赖 FastAPI，
供后续 Agent 工具注册表（s4）与路由层共用。

约束：
- 只读写模拟课表与教务只读数据；不存在任何真实选课/抢课入口。
- 所有写操作走 ``plans.store``，不直接改文件。
- 不可选且未强制的加课请求抛 :class:`IneligibleItemError`，由调用方决定如何
  呈现；``force=True`` 只跳过资格判定，不跳过课程存在性校验。
- 所有写操作在 store 层用单次原子写生成版本快照；``source="ai"`` 标记 AI 触发。
"""

from __future__ import annotations

import logging
from typing import List, Optional, Sequence, Tuple

import httpx

from models.schemas import (
    CourseInfo,
    CourseQuery,
    OptimizeRequest,
    OptimizeResult,
    Plan,
    PlanAnalysis,
    PlanItem,
    PlanItemAddRequest,
    PlanItemReplaceRequest,
    PlanMetrics,
    PlanPreviewResult,
    PlanSettings,
    PlanVersionDetail,
    PlanVersionSummary,
    SelectPreflightItem,
    SelectPreflightResult,
)
from plans import store
from plans.analysis import analyze_plan as _analyze_plan
from plans.course_resolver import (
    course_to_item,
    resolve_plan_item,
    schedule_items,
)
from plans.eligibility import apply_eligibility, evaluate_item
from plans.metrics import compute_metrics
from plans.optimizer import find_conflicts, optimize
from scraper.courses import fetch_available_courses

logger = logging.getLogger(__name__)


class LoginRequiredError(PermissionError):
    """需要已登录的教务会话才能解析课程。"""


class CourseResolutionError(LookupError):
    """课程号/课序号无法从教务数据解析。"""


class IneligibleItemError(ValueError):
    """课程不可选且未强制加入。"""

    def __init__(self, ident: str, reasons: Sequence[str]) -> None:
        self.ident = ident
        self.reasons = list(reasons)
        detail = "；".join(self.reasons) or "不满足选课条件"
        super().__init__(
            f"{ident} 不可选：{detail}"
            "（自动判定为启发式，可能不准确；可使用 force 强制加入并自行判断）"
        )


# ── 内部工具 ─────────────────────────────────────────────────


def _ident(course_code: str, seq_code: str) -> str:
    return f"{course_code}/{seq_code}"


def _count_periods(items: Sequence[PlanItem], periods: Sequence[int]) -> int:
    wanted = set(periods)
    total = 0
    for item in items:
        for slot in item.time_slots:
            total += len(
                wanted
                & set(
                    range(slot.start_period, slot.start_period + slot.duration)
                )
            )
    return total


def _same(
    first_code: str, first_seq: str, second_code: str, second_seq: str
) -> bool:
    return first_code == second_code and first_seq == second_seq


def _slot_end(slot) -> int:
    return slot.start_period + slot.duration - 1


def _matches_query(course: CourseInfo, query: CourseQuery) -> bool:
    if query.weekdays:
        allowed = set(query.weekdays)
        if not any(slot.weekday in allowed for slot in course.time_slots):
            return False

    if query.period_from is not None or query.period_to is not None:
        low = query.period_from if query.period_from is not None else 1
        high = query.period_to if query.period_to is not None else 12
        if not any(
            slot.start_period <= high and _slot_end(slot) >= low
            for slot in course.time_slots
        ):
            return False

    if query.min_credit is not None and course.credit < query.min_credit:
        return False
    if query.max_credit is not None and course.credit > query.max_credit:
        return False
    if query.only_available and course.remaining <= 0:
        return False
    return True


def _compact_course(course: CourseInfo) -> dict:
    """紧凑摘要：只保留工具/Agent 需要的关键字段。"""
    return {
        "course_code": course.course_code,
        "seq_code": course.seq_code,
        "name": course.name,
        "teachers": list(course.teachers),
        "credit": course.credit,
        "time_slots": [slot.model_dump() for slot in course.time_slots],
        "campus": course.campus,
        "classroom": course.classroom,
        "department": course.department,
        "course_category": course.course_category,
        "course_category2": course.course_category2,
        "restriction": course.restriction,
        "selection_mode": course.selection_mode,
        "week_desc": course.week_desc,
        "capacity": course.capacity,
        "enrolled": course.enrolled,
        "remaining": course.remaining,
    }


# ── 查询与预览 ───────────────────────────────────────────────


async def search_courses(
    client: httpx.AsyncClient, query: CourseQuery
) -> List[dict]:
    """
    查询可选课程。

    复用 ``fetch_available_courses`` 的原生/本地过滤，再叠加星期、节次范围、
    学分、余量与分页过滤，返回紧凑摘要列表。
    """
    courses = await fetch_available_courses(
        client,
        mode=query.mode,
        keyword=query.keyword,
        teacher=query.teacher,
        campus=query.campus,
        department=query.department,
        course_category=query.course_category,
    )
    filtered = [course for course in courses if _matches_query(course, query)]
    filtered.sort(key=lambda course: (course.course_code, course.seq_code))
    window = filtered[query.offset: query.offset + query.limit]
    return [_compact_course(course) for course in window]


def preview_add(
    plan: Plan, item: PlanItem, settings: PlanSettings
) -> PlanPreviewResult:
    """只读评估把 ``item`` 加入计划的影响，不写存储。"""
    selectable, reasons = evaluate_item(item, plan.items, settings)
    ident = _ident(item.course_code, item.seq_code)
    conflicts = [
        conflict
        for conflict in find_conflicts(list(plan.items) + [item])
        if ident in (conflict.course_a, conflict.course_b)
    ]
    return PlanPreviewResult(
        selectable=selectable,
        reasons=list(reasons),
        conflicts=conflicts,
        would_add=item,
        plan_metrics_after=compute_metrics(list(plan.items) + [item]),
    )


def _preflight_entry(
    item: PlanItem, reasons: Sequence[str]
) -> SelectPreflightItem:
    return SelectPreflightItem(
        course_code=item.course_code,
        seq_code=item.seq_code,
        name=item.name,
        reasons=list(reasons),
    )


async def select_preflight(
    client_id: str,
    plan_id: str,
    client: Optional[httpx.AsyncClient] = None,
) -> SelectPreflightResult:
    """一键选课只读预检：不写计划，也不调用任何真实选课端点。

    - 拉取当前真实课表，按课程号跳过计划中已在本学期课表的课程；
    - 对剩余计划课程复用资格判定（余量为硬事实 + 可解释软提示）；
    - 时间冲突同时覆盖「候选与当前课表」与「候选与候选」两类：
      候选按计划顺序依次接受，后出现且与已接受候选冲突的课程记为失败；
    - 返回 candidates / skipped / failed 三组可读清单。
    """
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)
    if client is None:
        raise LoginRequiredError("未登录，无法获取当前课表")

    current = await schedule_items(client)
    current_codes = {item.course_code for item in current}
    settings = await store.get_settings(client_id)

    candidates: List[SelectPreflightItem] = []
    skipped: List[SelectPreflightItem] = []
    failed: List[SelectPreflightItem] = []
    accepted: List[PlanItem] = []

    for item in plan.items:
        if item.course_code in current_codes:
            skipped.append(
                _preflight_entry(item, ["已在当前课表中，按课程号跳过"])
            )
            continue

        # 与真实课表、已接受候选分别检测冲突与余量；接受者参与后续判定。
        selectable, reasons = evaluate_item(
            item, list(current) + accepted, settings
        )
        if not selectable:
            failed.append(_preflight_entry(item, reasons))
            continue
        candidates.append(_preflight_entry(item, reasons))
        accepted.append(item)

    return SelectPreflightResult(
        candidates=candidates, skipped=skipped, failed=failed
    )


# ── 批量写操作 ───────────────────────────────────────────────


async def add_items(
    client_id: str,
    plan_id: str,
    requests: Sequence[PlanItemAddRequest],
    replace: bool = False,
    client: Optional[httpx.AsyncClient] = None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """
    批量加课；``replace=True`` 时用该列表替换计划内全部课程。

    先完成全部解析与资格校验，再由 store 单次原子写入并生成一条版本快照，
    避免部分写入后的半成品状态。
    """
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)
    if client is None:
        raise LoginRequiredError("未登录，无法解析课程")

    settings = await store.get_settings(client_id)
    resolved: List[PlanItem] = []

    for request in requests:
        if any(
            _same(
                request.course_code, request.seq_code,
                existing.course_code, existing.seq_code,
            )
            for existing in resolved
        ):
            raise store.DuplicateItemError(
                _ident(request.course_code, request.seq_code)
            )
        if not replace and any(
            _same(
                request.course_code, request.seq_code,
                existing.course_code, existing.seq_code,
            )
            for existing in plan.items
        ):
            raise store.DuplicateItemError(
                _ident(request.course_code, request.seq_code)
            )

        item = await resolve_plan_item(
            client, request.course_code, request.seq_code
        )
        if item is None:
            raise CourseResolutionError(
                _ident(request.course_code, request.seq_code)
            )

        base = [] if replace else list(plan.items)
        selectable, reasons = evaluate_item(item, base + resolved, settings)
        item.selectable = selectable
        item.select_reasons = list(reasons)
        item.forced = request.force
        if not selectable and not request.force:
            raise IneligibleItemError(
                _ident(item.course_code, item.seq_code), reasons
            )
        resolved.append(item)

    return await store.add_items(
        client_id,
        plan_id,
        resolved,
        replace=replace,
        source=source,
        label=label,
    )


async def remove_items(
    client_id: str,
    plan_id: str,
    identifiers: Sequence[Tuple[str, str]],
    source: str = "manual",
    label: str = "",
) -> Plan:
    """批量删课；不存在的条目跳过，全部不存在时抛 ``ItemNotFoundError``。"""
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)

    matched = [
        (course_code, seq_code)
        for course_code, seq_code in identifiers
        if any(
            _same(course_code, seq_code, item.course_code, item.seq_code)
            for item in plan.items
        )
    ]
    if not matched:
        raise store.ItemNotFoundError("批量删除未匹配任何课程")
    return await store.remove_items(
        client_id, plan_id, matched, source=source, label=label
    )


async def replace_item(
    client_id: str,
    plan_id: str,
    old_course_code: str,
    old_seq_code: str,
    request: PlanItemReplaceRequest,
    client: Optional[httpx.AsyncClient] = None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """用一门新课程原子替换计划内的指定课程（单次版本快照）。"""
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)

    old_item = next(
        (
            item for item in plan.items
            if _same(old_course_code, old_seq_code, item.course_code, item.seq_code)
        ),
        None,
    )
    if old_item is None:
        raise store.ItemNotFoundError(_ident(old_course_code, old_seq_code))
    if client is None:
        raise LoginRequiredError("未登录，无法解析课程")

    if any(
        item is not old_item
        and _same(
            request.new_course_code, request.new_seq_code,
            item.course_code, item.seq_code,
        )
        for item in plan.items
    ):
        raise store.DuplicateItemError(
            _ident(request.new_course_code, request.new_seq_code)
        )

    new_item = await resolve_plan_item(
        client, request.new_course_code, request.new_seq_code
    )
    if new_item is None:
        raise CourseResolutionError(
            _ident(request.new_course_code, request.new_seq_code)
        )

    settings = await store.get_settings(client_id)
    others = [item for item in plan.items if item is not old_item]
    selectable, reasons = evaluate_item(new_item, others, settings)
    new_item.selectable = selectable
    new_item.select_reasons = list(reasons)
    new_item.forced = request.force
    if not selectable and not request.force:
        raise IneligibleItemError(
            _ident(new_item.course_code, new_item.seq_code), reasons
        )

    return await store.replace_item(
        client_id,
        plan_id,
        old_course_code,
        old_seq_code,
        new_item,
        source=source,
        label=label,
    )


async def patch_item(
    client_id: str,
    plan_id: str,
    course_code: str,
    seq_code: str,
    locked: Optional[bool] = None,
    required: Optional[bool] = None,
    forced: Optional[bool] = None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """更新单个课程项的锁定/必选/强制状态（转调 store，生成版本快照）。"""
    return await store.patch_item(
        client_id,
        plan_id,
        course_code,
        seq_code,
        locked=locked,
        required=required,
        forced=forced,
        source=source,
        label=label,
    )


# ── 计划查询 / 分析 / 指标 / 优化 ────────────────────────────


async def list_plans(client_id: str):
    return await store.list_plans(client_id)


async def get_plan(client_id: str, plan_id: str) -> Optional[Plan]:
    return await store.get_plan(client_id, plan_id)


async def create_plan(
    client_id: str,
    name: str,
    items=None,
    source: str = "manual",
    label: str = "",
) -> Plan:
    return await store.create_plan(
        client_id, name, items, source=source, label=label
    )


async def duplicate_plan(
    client_id: str,
    plan_id: str,
    source: str = "manual",
    label: str = "",
) -> Optional[Plan]:
    return await store.duplicate_plan(
        client_id, plan_id, source=source, label=label
    )


async def plan_metrics(
    client_id: str, plan_id: str, week: Optional[int] = None
) -> PlanMetrics:
    """按当前设置重算资格后返回计划指标。"""
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)
    settings = await store.get_settings(client_id)
    apply_eligibility(plan.items, settings)
    return compute_metrics(plan.items, week=week)


async def analyze_plan(
    client_id: str, plan_id: str, iterations: int
) -> PlanAnalysis:
    """对计划做确定性分析（纯计算，调用方负责线程池）。"""
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)
    settings = await store.get_settings(client_id)
    return _analyze_plan(plan, settings, iterations)


async def optimize_plan(
    client_id: str,
    plan_id: str,
    options: OptimizeRequest,
    client: Optional[httpx.AsyncClient] = None,
    source: str = "manual",
    label: str = "优化写回计划",
) -> OptimizeResult:
    """
    从可选课程目录取候选并做通用约束优化。

    ``apply=true`` 且结果可行时，用 store 的版本化写入整体替换计划课程
    （单次原子快照，可回滚）；不可行或无选中课程时不写回并说明原因。
    """
    plan = await store.get_plan(client_id, plan_id)
    if plan is None:
        raise store.PlanNotFoundError(plan_id)
    if client is None:
        raise LoginRequiredError("未登录，无法获取候选课程")

    plan_settings = await store.get_settings(client_id)
    pinned = [
        item for item in plan.items if item.locked or item.required or item.forced
    ]
    pinned_ids = {_ident(item.course_code, item.seq_code) for item in pinned}

    courses = await fetch_available_courses(client, mode="free")
    candidates: List[PlanItem] = []
    skipped_ineligible = 0
    for course in courses:
        if course.remaining <= 0:
            continue
        item = course_to_item(course)
        if _ident(item.course_code, item.seq_code) in pinned_ids:
            continue
        # 候选必须通过当前资格判定（针对保留课程与用户专业），避免写回不可选课程。
        selectable, _reasons = evaluate_item(item, pinned, plan_settings)
        if not selectable:
            skipped_ineligible += 1
            continue
        candidates.append(item)
    candidates.sort(key=lambda item: (item.course_code, item.seq_code))
    candidates = candidates[: options.candidate_limit]

    constraints = options.constraints.model_copy(deep=True)
    notes: List[str] = []
    if pinned:
        pinned_early = _count_periods(pinned, (1, 2))
        pinned_late = _count_periods(pinned, (9, 10, 11, 12))
        pinned_credit = sum(item.credit for item in pinned)
        if constraints.max_early is not None:
            constraints.max_early = max(0, constraints.max_early - pinned_early)
        if constraints.max_late is not None:
            constraints.max_late = max(0, constraints.max_late - pinned_late)
        if constraints.min_credit is not None:
            constraints.min_credit = max(0.0, constraints.min_credit - pinned_credit)
        if constraints.max_credit is not None:
            constraints.max_credit = max(0.0, constraints.max_credit - pinned_credit)
        notes.append(
            f"保留锁定/必选/强制课程 {len(pinned)} 门（不从优化候选中移除）"
        )
    if skipped_ineligible:
        notes.append(f"已排除 {skipped_ineligible} 门资格不符的候选课程")

    result = optimize(candidates, constraints)
    notes = list(result.notes) + notes
    selected = list(result.selected)
    if pinned:
        selected = pinned + [
            item
            for item in selected
            if _ident(item.course_code, item.seq_code) not in pinned_ids
        ]

    if not options.apply:
        return result.model_copy(
            update={"applied": False, "selected": selected, "notes": notes}
        )

    if not result.feasible:
        notes.append("结果不满足全部硬约束，未写回计划")
        return result.model_copy(
            update={"applied": False, "selected": selected, "notes": notes}
        )
    if not selected:
        notes.append("没有可写回的课程，未修改计划")
        return result.model_copy(update={"applied": False, "notes": notes})

    await store.add_items(
        client_id,
        plan_id,
        list(selected),
        replace=True,
        source=source,
        label=label,
    )
    notes.append("已按优化结果版本化写入计划（可回滚；锁定/必选/强制课程已保留）")
    return result.model_copy(
        update={"applied": True, "selected": selected, "notes": notes}
    )


# ── 版本历史（s2）────────────────────────────────────────────


async def list_versions(
    client_id: str, plan_id: str
) -> List[PlanVersionSummary]:
    """返回计划版本摘要（最新在前），供 Agent 与前端历史面板复用。"""
    return await store.list_versions(client_id, plan_id)


async def get_version(
    client_id: str, plan_id: str, version_id: str
) -> PlanVersionDetail:
    """返回单个版本的完整快照。"""
    return await store.get_version(client_id, plan_id, version_id)


async def restore_version(
    client_id: str,
    plan_id: str,
    version_id: str,
    source: str = "manual",
    label: str = "",
) -> Plan:
    """回滚到指定版本；回滚本身生成一条新版本。"""
    return await store.restore_version(
        client_id, plan_id, version_id, source=source, label=label
    )
