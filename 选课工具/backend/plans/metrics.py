"""
模拟课表派生指标

从 ``PlanItem`` 列表做只读、确定性的节次占用统计，供查询、预览、优化与
AI 工具复用。指标只关心「哪些节次被占用」，不依赖作息钟点，因此不需要
``PlanSettings``；调用方可在需要时先按当前设置重算资格后再计算。

口径：
- 早课为 1-2 节，晚课为 9-12 节；计数单位为「被占用的节次」。
- ``evening_free`` 表示该天 9-12 节无课；``free_day`` 表示该天完全无课。
- ``week`` 给定时只统计该周生效的课程；周次未解析（空）的课程按全学期计入。
"""

from __future__ import annotations

from typing import Dict, List, Optional, Sequence, Set

from models.schemas import DayMetrics, PlanItem, PlanMetrics

_EARLY_PERIODS = (1, 2)
_EVENING_PERIODS = range(9, 13)
_MAX_PERIOD = 12


def _active_in_week(item: PlanItem, week: Optional[int]) -> bool:
    """给定周次时过滤课程；周次未解析视为全学期生效。"""
    if week is None:
        return True
    if not item.weeks:
        return True
    return week in item.weeks


def _occupied_by_weekday(items: Sequence[PlanItem]) -> Dict[int, Set[int]]:
    occupied: Dict[int, Set[int]] = {weekday: set() for weekday in range(1, 8)}
    for item in items:
        for slot in item.time_slots:
            end = min(slot.start_period + slot.duration, _MAX_PERIOD + 1)
            if slot.weekday not in occupied:
                continue
            occupied[slot.weekday].update(range(slot.start_period, end))
    return occupied


def compute_metrics(
    items: Sequence[PlanItem], week: Optional[int] = None
) -> PlanMetrics:
    """
    计算逐日占用、早/晚课节数、最早/最晚节次与汇总。

    Args:
        items: 计划课程项。
        week: 可选周次；给定时只统计该周生效的课程。

    Returns:
        PlanMetrics。相同输入始终返回相同结果。
    """
    active = [item for item in items if _active_in_week(item, week)]
    occupied = _occupied_by_weekday(active)

    days: List[DayMetrics] = []
    for weekday in range(1, 8):
        periods = sorted(occupied[weekday])
        early_count = sum(1 for period in periods if period in _EARLY_PERIODS)
        late_count = sum(1 for period in periods if period in _EVENING_PERIODS)
        days.append(
            DayMetrics(
                weekday=weekday,
                occupied_periods=periods,
                early_count=early_count,
                late_count=late_count,
                earliest_period=periods[0] if periods else None,
                latest_period=periods[-1] if periods else None,
                evening_free=late_count == 0,
                free_day=not periods,
            )
        )

    return PlanMetrics(
        days=days,
        evening_free_weekdays=[d.weekday for d in days if d.evening_free],
        free_weekdays=[d.weekday for d in days if d.free_day],
        total_early=sum(d.early_count for d in days),
        total_late=sum(d.late_count for d in days),
        total_credit=round(sum(item.credit for item in active), 2),
    )
