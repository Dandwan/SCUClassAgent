"""
模拟课表周序列

为前端双轴统计图提供只读、确定性的 day × period × metric 周序列：

- ``day``：``all`` 或 ``1``–``7``；``period``：``all``/``morning``/``afternoon``/
  ``evening``；``metric``：``stress``/``periods``/``full_probability``。
- 周次取 ``weeks=1..max_week``，按课程周次过滤；周次为空（解析失败）按全学期计入。
- ``all`` 维为各星期 / 各窗口的平均值。
- 不访问教务、不使用随机数；同一计划与设置始终得到相同数值。

口径复用 ``plans.analysis``：

- 单课选中概率与 ``_selection_probability`` 一致（余量估算；锁定/必选/课表
  来源视为已选中）。
- 压力复用 ``PlanSettings.stress_weights`` 与「连续节次 / 跨校区」口径，按逐门
  课程独立计算期望值：``q[p]`` 为节次 p 至少被一门选中课程覆盖的概率，
  相邻节次使用联合概率 ``P(两节都被覆盖)``。
- ``periods`` 为窗口内期望节次；``full_probability`` 为窗口内各节次覆盖概率的
  乘积近似（``all`` 沿用分析引擎的 1-8 节「满课」定义）。
"""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Tuple

from models.schemas import (
    Plan,
    PlanItem,
    PlanSeries,
    PlanSeriesResponse,
    PlanSettings,
    StressWeights,
)
from plans.analysis import _selection_probability
from plans.eligibility import apply_eligibility
from plans.weeks import max_week

DAY_ALL = "all"
PERIOD_ALL = "all"

VALID_DAYS: Tuple[str, ...] = ("all", "1", "2", "3", "4", "5", "6", "7")
VALID_PERIODS: Tuple[str, ...] = ("all", "morning", "afternoon", "evening")
VALID_METRICS: Tuple[str, ...] = ("stress", "periods", "full_probability")

_UNITS: Dict[str, str] = {
    "stress": "score",
    "periods": "periods",
    "full_probability": "probability",
}

_WEEKDAYS: Tuple[int, ...] = (1, 2, 3, 4, 5, 6, 7)
_MAX_PERIOD = 12
_EARLY_PERIODS = (1, 2)
_LATE_PERIODS = (9, 10, 11, 12)

# 压力 / 期望节次的统计窗口。
_PERIOD_SETS: Dict[str, Tuple[int, ...]] = {
    "all": tuple(range(1, _MAX_PERIOD + 1)),
    "morning": tuple(range(1, 5)),
    "afternoon": tuple(range(5, 9)),
    "evening": tuple(range(9, 13)),
}

# 「满课」的统计窗口：与 analysis.full_day_probability 的 1-8 节定义对齐。
_FULL_SETS: Dict[str, Tuple[int, ...]] = {
    "all": tuple(range(1, 9)),
    "morning": tuple(range(1, 5)),
    "afternoon": tuple(range(5, 9)),
    "evening": tuple(range(9, 13)),
}


# ── 查询参数 ─────────────────────────────────────────────────

def _resolve_tokens(
    values: Optional[Sequence[str]], allowed: Tuple[str, ...], label: str
) -> List[str]:
    """解析重复参数或逗号分隔参数；缺省返回全部允许值。"""
    if not values:
        return list(allowed)

    resolved: List[str] = []
    for raw in values:
        for token in str(raw).split(","):
            token = token.strip()
            if not token:
                continue
            if token not in allowed:
                raise ValueError(
                    f"未知的{label}：{token}（可选 {', '.join(allowed)}）"
                )
            if token not in resolved:
                resolved.append(token)
    return resolved or list(allowed)


# ── 单周 / 单日覆盖 ──────────────────────────────────────────

def _active_in_week(item: PlanItem, week: int) -> bool:
    """给定周次时过滤课程；周次未解析视为全学期生效。"""
    return not item.weeks or week in item.weeks


def _day_entries(
    items: Sequence[PlanItem], weekday: int
) -> List[Tuple[float, frozenset, str, int]]:
    """返回某天可占用节次的课程项：(概率, 覆盖节次, 校区, 原顺序)。"""
    entries: List[Tuple[float, frozenset, str, int]] = []
    for order, item in enumerate(items):
        probability = _selection_probability(item)
        if probability <= 0.0:
            continue
        covered = set()
        for slot in item.time_slots:
            if slot.weekday != weekday:
                continue
            end = min(slot.start_period + slot.duration, _MAX_PERIOD + 1)
            covered.update(range(slot.start_period, end))
        if covered:
            entries.append(
                (probability, frozenset(covered), item.campus or "", order)
            )
    return entries


def _free_probability(
    entries: Sequence[Tuple[float, frozenset, str, int]],
    periods: Sequence[int],
) -> float:
    """指定节次集合全部空闲的概率（相关课程独立未被选中）。"""
    target = set(periods)
    result = 1.0
    for probability, covered, _campus, _order in entries:
        if covered & target:
            result *= 1.0 - probability
    return result


def _period_probability(
    entries: Sequence[Tuple[float, frozenset, str, int]], period: int
) -> float:
    """节次至少被一门选中课程覆盖的概率。"""
    return 1.0 - _free_probability(entries, (period,))


def _expected_periods(
    entries: Sequence[Tuple[float, frozenset, str, int]],
    periods: Sequence[int],
) -> float:
    return sum(_period_probability(entries, period) for period in periods)


def _campus_by_period(
    entries: Sequence[Tuple[float, frozenset, str, int]],
    periods: Sequence[int],
) -> Dict[int, str]:
    """每个节次的代表校区：覆盖课程中概率最高者（同概率取原顺序更早者）。"""
    target = set(periods)
    campuses: Dict[int, str] = {}
    best_probability: Dict[int, float] = {}
    best_order: Dict[int, int] = {}
    for probability, covered, campus, order in entries:
        for period in covered & target:
            current = best_probability.get(period)
            if (
                current is None
                or probability > current
                or (probability == current and order < best_order[period])
            ):
                best_probability[period] = probability
                best_order[period] = order
                campuses[period] = campus
    return campuses


def _expected_stress(
    entries: Sequence[Tuple[float, frozenset, str, int]],
    periods: Sequence[int],
    weights: StressWeights,
) -> float:
    """窗口内期望压力，复用分析引擎的权重与连续/跨校区口径。"""
    window = tuple(sorted(periods))
    stress = weights.per_period * _expected_periods(entries, window)

    early = tuple(period for period in window if period in _EARLY_PERIODS)
    if early:
        stress += weights.early_penalty * (
            1.0 - _free_probability(entries, early)
        )

    late = tuple(period for period in window if period in _LATE_PERIODS)
    if late:
        stress += weights.late_penalty * (
            1.0 - _free_probability(entries, late)
        )

    campuses = _campus_by_period(entries, window)
    for first, second in zip(window, window[1:]):
        if second != first + 1:
            continue
        # P(两节都占用) = q1 + q2 - 1 + P(两节都空闲)。
        both = (
            1.0
            - _free_probability(entries, (first,))
            - _free_probability(entries, (second,))
            + _free_probability(entries, (first, second))
        )
        both = min(1.0, max(0.0, both))
        stress += weights.consecutive_penalty * both
        if campuses.get(first, "") != campuses.get(second, ""):
            stress += weights.campus_transfer_penalty * both
    return stress


def _full_probability(
    entries: Sequence[Tuple[float, frozenset, str, int]], period_key: str
) -> float:
    """窗口内全部节次均被覆盖的概率（各节次覆盖概率的乘积近似）。"""
    result = 1.0
    for period in _FULL_SETS[period_key]:
        result *= _period_probability(entries, period)
    return result


def _day_value(
    entries: Sequence[Tuple[float, frozenset, str, int]],
    period_key: str,
    metric: str,
    weights: StressWeights,
) -> float:
    if metric == "periods":
        return _expected_periods(entries, _PERIOD_SETS[period_key])
    if metric == "stress":
        return _expected_stress(entries, _PERIOD_SETS[period_key], weights)
    return _full_probability(entries, period_key)


def _round(value: float) -> float:
    """四舍五入到 4 位；把 NaN/Inf 与 -0.0 归一为有限值。"""
    value = float(value)
    if not math.isfinite(value):
        return 0.0
    return round(value, 4) + 0.0


# ── 入口 ─────────────────────────────────────────────────────

def build_plan_series(
    plan: Plan,
    plan_settings: PlanSettings,
    days: Optional[Sequence[str]] = None,
    periods: Optional[Sequence[str]] = None,
    metrics: Optional[Sequence[str]] = None,
) -> PlanSeriesResponse:
    """
    计算计划的周序列。

    Args:
        plan: 计划详情。
        plan_settings: 该客户端的计划设置（压力权重、作息）。
        days / periods / metrics: 可选的 day × period × metric 维度；缺省返回全部组合。

    Returns:
        PlanSeriesResponse，``series[].values`` 与 ``weeks`` 一一对齐。

    Raises:
        ValueError: 维度取值非法。
    """
    day_keys = _resolve_tokens(days, VALID_DAYS, " day")
    period_keys = _resolve_tokens(periods, VALID_PERIODS, " period")
    metric_keys = _resolve_tokens(metrics, VALID_METRICS, " metric")

    # 资格会改变单课概率（余量/冲突），与分析引擎保持一致；在副本上计算，
    # 不修改调用方持有的计划对象。
    items = apply_eligibility(
        [item.model_copy(deep=True) for item in plan.items], plan_settings
    )
    weeks = list(range(1, max_week(items) + 1))
    weights = plan_settings.stress_weights

    entries_by_week = []
    for week in weeks:
        active = [item for item in items if _active_in_week(item, week)]
        entries_by_week.append(
            {weekday: _day_entries(active, weekday) for weekday in _WEEKDAYS}
        )

    series: List[PlanSeries] = []
    for day in day_keys:
        for period in period_keys:
            for metric in metric_keys:
                values: List[float] = []
                for by_day in entries_by_week:
                    if day == DAY_ALL:
                        raw = sum(
                            _day_value(
                                by_day[weekday], period, metric, weights
                            )
                            for weekday in _WEEKDAYS
                        ) / len(_WEEKDAYS)
                    else:
                        raw = _day_value(
                            by_day[int(day)], period, metric, weights
                        )
                    values.append(_round(raw))
                series.append(
                    PlanSeries(
                        day=day,
                        period=period,
                        metric=metric,
                        unit=_UNITS[metric],
                        values=values,
                    )
                )

    return PlanSeriesResponse(plan_id=plan.id, weeks=weeks, series=series)
