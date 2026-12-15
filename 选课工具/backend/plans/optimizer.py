"""
通用确定性优化器

输入候选 ``PlanItem`` 列表与 ``OptimizeConstraints``，输出一组满足硬约束的
课程组合与派生指标。算法为「按偏好得分排序的贪心 + 剪枝」：

- 硬约束：周次/节次冲突、``forbidden_periods``、``max_early``、``max_late``、
  ``min_credit`` / ``max_credit``。
- 软目标：``preferred_categories``、``preferred_keywords``、热度代理
  （``(capacity - remaining) / capacity`` 的选课需求占比）按权重累加。
- 结果确定、可复现；但贪心不保证全局最优，输出始终附带该说明。

本模块为纯函数，不读写存储、不发起网络请求。``apply`` 写回由服务层在
版本历史就绪（s2）后接入。
"""

from __future__ import annotations

from typing import Dict, List, Optional, Sequence, Set, Tuple

from models.schemas import OptimizeConstraints, OptimizeResult, PlanConflict, PlanItem
from plans.metrics import compute_metrics

DEFAULT_WEIGHTS: Dict[str, float] = {
    "category": 2.0,
    "keyword": 1.5,
    "popularity": 1.0,
}

_EARLY_PERIODS = (1, 2)
_EVENING_PERIODS = range(9, 13)
_MAX_PERIOD = 12


def _ident(item: PlanItem) -> str:
    return f"{item.course_code}/{item.seq_code}"


def _periods_by_weekday(item: PlanItem) -> Dict[int, Set[int]]:
    by_day: Dict[int, Set[int]] = {}
    for slot in item.time_slots:
        end = min(slot.start_period + slot.duration, _MAX_PERIOD + 1)
        by_day.setdefault(slot.weekday, set()).update(
            range(slot.start_period, end)
        )
    return by_day


def _early_count(item: PlanItem) -> int:
    return sum(
        1 for periods in _periods_by_weekday(item).values()
        for period in periods if period in _EARLY_PERIODS
    )


def _late_count(item: PlanItem) -> int:
    return sum(
        1 for periods in _periods_by_weekday(item).values()
        for period in periods if period in _EVENING_PERIODS
    )


def _weeks_overlap(first: Sequence[int], second: Sequence[int]) -> bool:
    """任一方周次未解析（空）时视为任意周，避免漏报冲突。"""
    if not first or not second:
        return True
    return bool(set(first) & set(second))


def _conflict(
    first: PlanItem, second: PlanItem
) -> Optional[Tuple[int, List[int]]]:
    """两门课程在共享周内的首个节次冲突（星期, 重叠节次）。"""
    if not _weeks_overlap(first.weeks, second.weeks):
        return None
    first_days = _periods_by_weekday(first)
    second_days = _periods_by_weekday(second)
    for weekday in sorted(set(first_days) & set(second_days)):
        overlap = sorted(first_days[weekday] & second_days[weekday])
        if overlap:
            return weekday, overlap
    return None


def find_conflicts(items: Sequence[PlanItem]) -> List[PlanConflict]:
    """列出所有两两时间冲突（与是否可选中无关）。"""
    results: List[PlanConflict] = []
    for index in range(len(items)):
        for other in range(index + 1, len(items)):
            hit = _conflict(items[index], items[other])
            if hit is None:
                continue
            weekday, overlap = hit
            results.append(
                PlanConflict(
                    course_a=_ident(items[index]),
                    course_b=_ident(items[other]),
                    weekday=weekday,
                    overlap_periods=overlap,
                )
            )
    return results


def _violates_forbidden(item: PlanItem, forbidden: Dict[int, List[int]]) -> bool:
    if not forbidden:
        return False
    for weekday, periods in _periods_by_weekday(item).items():
        banned = set(forbidden.get(weekday) or [])
        if periods & banned:
            return True
    return False


def _effective_weights(constraints: OptimizeConstraints) -> Dict[str, float]:
    weights = dict(DEFAULT_WEIGHTS)
    for key, value in (constraints.weights or {}).items():
        if isinstance(value, (int, float)) and value >= 0:
            weights[key] = float(value)
    return weights


def _score(item: PlanItem, constraints: OptimizeConstraints, weights: Dict[str, float]) -> float:
    score = 0.0

    categories = set(constraints.preferred_categories or [])
    if categories and (
        item.course_category in categories or item.course_category2 in categories
    ):
        score += weights.get("category", 0.0)

    keywords = [k for k in (constraints.preferred_keywords or []) if k]
    if keywords and any(k.lower() in item.name.lower() for k in keywords):
        score += weights.get("keyword", 0.0)

    if item.capacity > 0:
        demand = (item.capacity - item.remaining) / item.capacity
        score += weights.get("popularity", 0.0) * min(1.0, max(0.0, demand))

    return score


def optimize(
    candidates: Sequence[PlanItem],
    constraints: OptimizeConstraints,
) -> OptimizeResult:
    """
    从候选中贪心挑选满足硬约束的课程组合。

    Args:
        candidates: 候选课程项（调用方负责去重与可用性预过滤）。
        constraints: 硬约束与偏好。

    Returns:
        OptimizeResult。``feasible`` 表示是否满足全部硬约束；即使不可行也会
        返回已选部分，便于调用方判断缺口。
    """
    min_credit = constraints.min_credit
    max_credit = constraints.max_credit
    if (
        min_credit is not None
        and max_credit is not None
        and min_credit > max_credit
    ):
        return OptimizeResult(
            candidates_considered=len(candidates),
            feasible=False,
            notes=["学分下限大于上限，约束不可满足"],
        )

    weights = _effective_weights(constraints)
    scored: List[Tuple[float, PlanItem]] = [
        (_score(item, constraints, weights), item) for item in candidates
    ]
    # 确定性排序：得分降序，同分按课程号/课序号。
    scored.sort(key=lambda pair: (-pair[0], pair[1].course_code, pair[1].seq_code))

    selected: List[PlanItem] = []
    selected_codes: Set[str] = set()
    early_total = 0
    late_total = 0
    credit_total = 0.0
    score_total = 0.0
    pruned = 0

    for score, item in scored:
        # 同一门课程只取一个课序号。
        if item.course_code in selected_codes:
            pruned += 1
            continue
        if _violates_forbidden(item, constraints.forbidden_periods):
            pruned += 1
            continue

        early = _early_count(item)
        late = _late_count(item)
        if constraints.max_early is not None and early_total + early > constraints.max_early:
            pruned += 1
            continue
        if constraints.max_late is not None and late_total + late > constraints.max_late:
            pruned += 1
            continue
        if max_credit is not None and credit_total + item.credit > max_credit + 1e-9:
            pruned += 1
            continue
        if any(_conflict(item, chosen) is not None for chosen in selected):
            pruned += 1
            continue

        selected.append(item)
        selected_codes.add(item.course_code)
        early_total += early
        late_total += late
        credit_total += item.credit
        score_total += score

    notes = ["贪心 + 剪枝的启发式结果，不保证全局最优"]
    if pruned:
        notes.append(
            f"剪枝跳过 {pruned} 个候选（课程重复/时段禁用/早晚上限/学分上限/时间冲突）"
        )
    if not candidates:
        notes.append("没有候选课程")

    feasible = True
    if min_credit is not None and credit_total < min_credit - 1e-9:
        feasible = False
        notes.append(
            f"已选学分 {round(credit_total, 2)} 低于下限 {min_credit}，当前约束下不可行"
        )
    if max_credit is not None and credit_total > max_credit + 1e-9:
        feasible = False

    return OptimizeResult(
        candidates_considered=len(candidates),
        selected=selected,
        metrics=compute_metrics(selected),
        score=round(score_total, 4),
        feasible=feasible,
        notes=notes,
    )
