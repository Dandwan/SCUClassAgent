"""
模拟课表分析引擎

纯函数、可复现的确定性分析：
- 固定随机种子 42，同一计划与设置重复调用得到相同数值结果（``generated_at`` 除外）。
- 单课按「余量估算」概率独立抽选，蒙特卡洛聚合每日期望/分位/满课/自由时间。
- 压力为可解释加权模型，权重来自 ``PlanSettings.stress_weights``。
- 周次折线按课程周次过滤后统计；解析失败的课程按全学期计入并在 notes 标注。
- 冲突检测不依赖概率，直接判断同天节次重叠。

本模块只读、不发起网络请求；调用方应通过 ``run_in_threadpool`` 执行，
避免阻塞事件循环。
"""

from __future__ import annotations

import math
import random
from datetime import datetime, timezone
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from config import settings as app_settings
from models.schemas import (
    DayAnalysis,
    PeriodTime,
    Plan,
    PlanAnalysis,
    PlanConflict,
    PlanItem,
    PlanSettings,
    StressWeights,
    WeekPoint,
)
from plans.eligibility import apply_eligibility, build_eligibility
from plans.weeks import max_week

RANDOM_SEED = 42
MIN_ITERATIONS = 1
MAX_ITERATIONS = 5000

_MORNING_PERIODS = range(1, 5)
_AFTERNOON_PERIODS = range(5, 9)
_EVENING_PERIODS = range(9, 13)
_FULL_DAY_PERIODS = range(1, 9)

_MINUTES_PER_DAY = 24 * 60

_WEEKDAY_NAMES = {
    1: "周一",
    2: "周二",
    3: "周三",
    4: "周四",
    5: "周五",
    6: "周六",
    7: "周日",
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── 概率与基础换算 ───────────────────────────────────────────


def _selection_probability(item: PlanItem) -> float:
    """
    单课被抽中的概率（余量估算，不是真实中签率）。

    - 真实课表来源视为已选中（1.0）。
    - 锁定/必选按 s1 契约语义保持选中（1.0）。
    - 其余按 clamp(remaining / capacity, 0, 1)；capacity<=0 时按 remaining
      是否为正取 1.0/0.0。
    """
    if item.forced or item.source == "schedule" or item.locked or item.required:
        return 1.0
    if not item.selectable:
        return 0.0
    if item.capacity <= 0:
        return 1.0 if item.remaining > 0 else 0.0
    return min(1.0, max(0.0, item.remaining / item.capacity))


def _parse_hm(value: str) -> int:
    """HH:MM → 当天分钟数。"""
    hour, minute = value.split(":", 1)
    return int(hour) * 60 + int(minute)


def _effective_periods(plan_settings: PlanSettings) -> List[PeriodTime]:
    """设置未带作息时回退配置中的 12 节默认作息。"""
    if plan_settings.periods:
        return list(plan_settings.periods)
    return [PeriodTime(**p) for p in app_settings.default_period_times]


def _period_minutes(periods: Sequence[PeriodTime]) -> Dict[int, Tuple[int, int]]:
    return {p.period: (_parse_hm(p.start), _parse_hm(p.end)) for p in periods}


# ── 单日指标 ─────────────────────────────────────────────────


def _stress(
    occupied: Dict[int, str], weights: StressWeights
) -> Tuple[int, float]:
    """
    单日压力：per_period*课时数 + early_penalty + late_penalty +
    consecutive_penalty*Σ(L-1) + campus_transfer_penalty*相邻课校区变化次数。
    """
    count = len(occupied)
    stress = weights.per_period * count

    if 1 in occupied or 2 in occupied:
        stress += weights.early_penalty
    if any(p in occupied for p in _EVENING_PERIODS):
        stress += weights.late_penalty

    consecutive = 0
    transfers = 0
    for period in range(1, 12):
        if period in occupied and (period + 1) in occupied:
            consecutive += 1
            if occupied[period] != occupied[period + 1]:
                transfers += 1

    stress += weights.consecutive_penalty * consecutive
    stress += weights.campus_transfer_penalty * transfers
    return count, stress


def _windows(
    today: Dict[int, str],
    tomorrow: Dict[int, str],
    times: Dict[int, Tuple[int, int]],
    sleep_wash_minutes: int,
) -> Tuple[Optional[int], Optional[int], Optional[int]]:
    """
    计算（午休、晚餐、过夜自由）分钟数。

    - 午休：上午末节结束 → 下午首节开始；任一端无课为 None。
    - 晚餐：下午末节结束 → 晚上首节开始；任一端无课为 None。
    - 过夜：当天末节结束 → 次日首节开始 − sleep_wash，跨午夜计算且不小于 0；
      任一端无课为 None。
    """
    morning = [p for p in today if p in _MORNING_PERIODS]
    afternoon = [p for p in today if p in _AFTERNOON_PERIODS]
    evening = [p for p in today if p in _EVENING_PERIODS]

    lunch: Optional[int] = None
    if morning and afternoon:
        lunch = times[min(afternoon)][0] - times[max(morning)][1]

    dinner: Optional[int] = None
    if afternoon and evening:
        dinner = times[min(evening)][0] - times[max(afternoon)][1]

    overnight: Optional[int] = None
    if today and tomorrow:
        gap = (
            times[min(tomorrow)][0]
            + _MINUTES_PER_DAY
            - times[max(today)][1]
        )
        overnight = max(0, gap - sleep_wash_minutes)

    return lunch, dinner, overnight


def _build_occupied(
    day_slots: Iterable[Tuple[int, int, int, str]],
    included: List[bool],
) -> Dict[int, str]:
    """按选中的课程项构造某天的节次→校区映射（冲突时先出现者为准）。"""
    occupied: Dict[int, str] = {}
    for index, start, duration, campus in day_slots:
        if not included[index]:
            continue
        end = min(start + duration, 13)
        for period in range(start, end):
            occupied.setdefault(period, campus)
    return occupied


# ── 蒙特卡洛 ─────────────────────────────────────────────────


class _Accumulator:
    """单次模拟的逐日样本与计数。"""

    def __init__(self) -> None:
        self.period_samples: List[List[int]] = [[] for _ in range(7)]
        self.stress_samples: List[List[float]] = [[] for _ in range(7)]
        self.full_counts: List[int] = [0] * 7
        self.lunch_samples: List[List[int]] = [[] for _ in range(7)]
        self.dinner_samples: List[List[int]] = [[] for _ in range(7)]
        self.overnight_samples: List[List[int]] = [[] for _ in range(7)]


def _simulate(
    items: Sequence[PlanItem],
    probabilities: Sequence[float],
    iterations: int,
    times: Dict[int, Tuple[int, int]],
    weights: StressWeights,
    sleep_wash_minutes: int,
    collect_windows: bool = True,
) -> _Accumulator:
    """对一组课程项执行蒙特卡洛，返回逐日样本。"""
    day_slots: Dict[int, List[Tuple[int, int, int, str]]] = {
        weekday: [] for weekday in range(1, 8)
    }
    for index, item in enumerate(items):
        for slot in item.time_slots:
            day_slots[slot.weekday].append(
                (index, slot.start_period, slot.duration, item.campus)
            )

    accumulator = _Accumulator()
    rng = random.Random(RANDOM_SEED)

    for _ in range(iterations):
        included = [rng.random() < p for p in probabilities]
        occupied_maps = {
            weekday: _build_occupied(day_slots[weekday], included)
            for weekday in range(1, 8)
        }

        for weekday in range(1, 8):
            occupied = occupied_maps[weekday]
            count, stress = _stress(occupied, weights)
            accumulator.period_samples[weekday - 1].append(count)
            accumulator.stress_samples[weekday - 1].append(stress)

            if all(p in occupied for p in _FULL_DAY_PERIODS):
                accumulator.full_counts[weekday - 1] += 1

            if collect_windows:
                next_weekday = weekday + 1 if weekday < 7 else 1
                lunch, dinner, overnight = _windows(
                    occupied,
                    occupied_maps[next_weekday],
                    times,
                    sleep_wash_minutes,
                )
                if lunch is not None:
                    accumulator.lunch_samples[weekday - 1].append(lunch)
                if dinner is not None:
                    accumulator.dinner_samples[weekday - 1].append(dinner)
                if overnight is not None:
                    accumulator.overnight_samples[weekday - 1].append(overnight)

    return accumulator


def _p80(values: Sequence[float]) -> float:
    """nearest-rank 的 80 分位。"""
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, math.ceil(0.8 * len(ordered)))
    rank = min(rank, len(ordered))
    return float(ordered[rank - 1])


def _mean_int(values: Sequence[int]) -> Optional[int]:
    """可选窗口的均值（四舍五入为整数）；无样本返回 None。"""
    if not values:
        return None
    return int(round(sum(values) / len(values)))


def _build_days(
    accumulator: _Accumulator, iterations: int, nap_sufficient_minutes: int
) -> List[DayAnalysis]:
    days: List[DayAnalysis] = []
    for weekday in range(1, 8):
        lunch = accumulator.lunch_samples[weekday - 1]
        nap_probability: Optional[float] = None
        if lunch:
            sufficient = sum(1 for v in lunch if v >= nap_sufficient_minutes)
            nap_probability = round(sufficient / len(lunch), 4)

        days.append(
            DayAnalysis(
                weekday=weekday,
                expected_periods=round(
                    sum(accumulator.period_samples[weekday - 1]) / iterations, 4
                ),
                periods_p80=round(
                    _p80(accumulator.period_samples[weekday - 1]), 4
                ),
                expected_stress=round(
                    sum(accumulator.stress_samples[weekday - 1]) / iterations, 4
                ),
                stress_p80=round(
                    _p80(accumulator.stress_samples[weekday - 1]), 4
                ),
                full_day_probability=round(
                    accumulator.full_counts[weekday - 1] / iterations, 4
                ),
                lunch_window_minutes=_mean_int(lunch),
                dinner_window_minutes=_mean_int(
                    accumulator.dinner_samples[weekday - 1]
                ),
                overnight_free_minutes=_mean_int(
                    accumulator.overnight_samples[weekday - 1]
                ),
                nap_sufficient_probability=nap_probability,
            )
        )
    return days


# ── 周次折线与冲突 ───────────────────────────────────────────


def _build_weeks(
    items: Sequence[PlanItem],
    probabilities: Sequence[float],
    iterations: int,
    times: Dict[int, Tuple[int, int]],
    weights: StressWeights,
    sleep_wash_minutes: int,
    total_weeks: int,
) -> List[WeekPoint]:
    """对 weeks=1..max_week 按课程周次过滤后统计每日平均与整周总压力。"""
    points: List[WeekPoint] = []
    for week in range(1, total_weeks + 1):
        active = [
            index
            for index, item in enumerate(items)
            if not item.weeks or week in item.weeks
        ]
        if not active:
            points.append(
                WeekPoint(
                    week=week,
                    daily_avg_stress=0.0,
                    weekly_total_stress=0.0,
                    expected_periods=0.0,
                )
            )
            continue

        accumulator = _simulate(
            [items[index] for index in active],
            [probabilities[index] for index in active],
            iterations,
            times,
            weights,
            sleep_wash_minutes,
            collect_windows=False,
        )
        total_periods = sum(
            sum(samples) for samples in accumulator.period_samples
        )
        total_stress = sum(
            sum(samples) for samples in accumulator.stress_samples
        )
        points.append(
            WeekPoint(
                week=week,
                daily_avg_stress=round(total_stress / (iterations * 7), 4),
                weekly_total_stress=round(total_stress / iterations, 4),
                expected_periods=round(total_periods / (iterations * 7), 4),
            )
        )
    return points


def _item_ident(item: PlanItem) -> str:
    return f"{item.course_code}/{item.seq_code}"


def _periods_by_day(item: PlanItem) -> Dict[int, set]:
    by_day: Dict[int, set] = {}
    for slot in item.time_slots:
        end = min(slot.start_period + slot.duration, 13)
        by_day.setdefault(slot.weekday, set()).update(
            range(slot.start_period, end)
        )
    return by_day


def _weeks_overlap(first: Optional[set], second: Optional[set]) -> bool:
    """None 表示周次未解析（按全学期），与任何课程都视为重叠。"""
    if first is None or second is None:
        return True
    return bool(first & second)


def _detect_conflicts(items: Sequence[PlanItem]) -> List[PlanConflict]:
    conflicts: List[PlanConflict] = []
    week_sets = [set(item.weeks) if item.weeks else None for item in items]
    slots_cache = [_periods_by_day(item) for item in items]

    for first in range(len(items)):
        for second in range(first + 1, len(items)):
            if not _weeks_overlap(week_sets[first], week_sets[second]):
                continue
            first_slots = slots_cache[first]
            second_slots = slots_cache[second]
            for weekday in sorted(set(first_slots) & set(second_slots)):
                overlap = sorted(
                    first_slots[weekday] & second_slots[weekday]
                )
                if overlap:
                    conflicts.append(
                        PlanConflict(
                            course_a=_item_ident(items[first]),
                            course_b=_item_ident(items[second]),
                            weekday=weekday,
                            overlap_periods=overlap,
                        )
                    )
    return conflicts


def _period_label(start: int, end: int) -> str:
    """节次区间可读标签：单节为「第 3 节」，多节为「第 3-4 节」。"""
    if start == end:
        return f"第 {start} 节"
    return f"第 {start}-{end} 节"


def _campus_transfer_notes(
    items: Sequence[PlanItem],
    plan_settings: PlanSettings,
    times: Dict[int, Tuple[int, int]],
) -> List[str]:
    """
    跨校区换课用时不足的确定性提示。

    按星期收集课程时间段并按开始节次排序；对相邻且周次重叠、校区不同且
    校区均非空的课程，用设置中的作息计算前一段结束到后一段开始的分钟间隔。
    间隔小于 ``campus_transfer_minutes`` 时追加可读 notes。时间段重叠的课程
    由 ``conflicts`` 单独报告，这里只检查不重叠的相邻课程。
    """
    transfer_minutes = plan_settings.campus_transfer_minutes
    notes: List[str] = []

    for weekday in range(1, 8):
        segments: List[Tuple[int, int, str, str, Optional[set]]] = []
        for item in items:
            week_set = set(item.weeks) if item.weeks else None
            for slot in item.time_slots:
                if slot.weekday != weekday:
                    continue
                end_period = min(slot.start_period + slot.duration - 1, 12)
                segments.append(
                    (
                        slot.start_period,
                        end_period,
                        item.campus.strip(),
                        _item_ident(item),
                        week_set,
                    )
                )
        segments.sort(key=lambda seg: (seg[0], seg[1]))

        for prev, current in zip(segments, segments[1:]):
            prev_start, prev_end, prev_campus, prev_ident, prev_weeks = prev
            next_start, next_end, next_campus, next_ident, next_weeks = current
            if not prev_campus or not next_campus:
                continue
            if prev_campus == next_campus:
                continue
            if not _weeks_overlap(prev_weeks, next_weeks):
                continue
            if next_start <= prev_end:
                # 节次重叠属于时间冲突，由 conflicts 报告。
                continue
            if prev_end not in times or next_start not in times:
                continue
            gap = times[next_start][0] - times[prev_end][1]
            if gap >= transfer_minutes:
                continue
            notes.append(
                f"{_WEEKDAY_NAMES[weekday]} {_period_label(prev_start, prev_end)}"
                f"（{prev_ident}，{prev_campus}）与 "
                f"{_period_label(next_start, next_end)}"
                f"（{next_ident}，{next_campus}）换校区用时不足："
                f"实际间隔 {gap} 分钟，至少需要 {transfer_minutes} 分钟"
            )
    return notes


def _build_notes(items: Sequence[PlanItem]) -> List[str]:
    """记录周次解析失败、缺少时间/课程名的课程项。"""
    notes: List[str] = []
    if not items:
        notes.append("计划为空，未包含任何课程")

    for item in items:
        ident = _item_ident(item)
        if not item.weeks:
            desc = item.week_desc.strip() or "空"
            notes.append(
                f"课程 {ident} 周次未解析（{desc}），已按全学期计入"
            )
        if not item.time_slots:
            notes.append(f"课程 {ident} 缺少上课时间，未纳入课表模拟")
        if not item.name:
            notes.append(f"课程 {ident} 缺少课程名信息（快照可能缺失）")
    return notes


# ── 入口 ─────────────────────────────────────────────────────


def analyze_plan(
    plan: Plan,
    plan_settings: PlanSettings,
    iterations: int,
) -> PlanAnalysis:
    """
    分析一张模拟课表。

    Args:
        plan: 计划详情。
        plan_settings: 该客户端的计划设置（作息、阈值、压力权重）。
        iterations: 蒙特卡洛迭代次数，必须位于 1-5000。

    Returns:
        PlanAnalysis。固定种子保证同输入重复调用数值一致。

    Raises:
        ValueError: 迭代次数越界。
    """
    if (
        not isinstance(iterations, int)
        or iterations < MIN_ITERATIONS
        or iterations > MAX_ITERATIONS
    ):
        raise ValueError(
            f"迭代次数必须在 {MIN_ITERATIONS}-{MAX_ITERATIONS} 之间"
        )

    items = apply_eligibility(list(plan.items), plan_settings)
    weights = plan_settings.stress_weights
    times = _period_minutes(_effective_periods(plan_settings))
    probabilities = [_selection_probability(item) for item in items]
    probability_by_ident = {
        f"{item.course_code}/{item.seq_code}": probability
        for item, probability in zip(items, probabilities)
    }

    accumulator = _simulate(
        items,
        probabilities,
        iterations,
        times,
        weights,
        plan_settings.sleep_wash_minutes,
    )
    days = _build_days(
        accumulator, iterations, plan_settings.nap_sufficient_minutes
    )

    weeks = _build_weeks(
        items,
        probabilities,
        iterations,
        times,
        weights,
        plan_settings.sleep_wash_minutes,
        max_week(items),
    )

    return PlanAnalysis(
        plan_id=plan.id,
        generated_at=_now_iso(),
        iterations=iterations,
        days=days,
        weeks=weeks,
        conflicts=_detect_conflicts(items),
        items=build_eligibility(items, plan_settings, probability_by_ident),
        notes=_build_notes(items)
        + _campus_transfer_notes(items, plan_settings, times),
    )
