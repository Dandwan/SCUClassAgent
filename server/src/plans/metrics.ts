/**
 * 模拟课表派生指标（移植自 `backend/plans/metrics.py`）。
 *
 * 从 `PlanItem` 列表做只读、确定性的节次占用统计，供查询、预览、优化与
 * AI 工具复用。指标只关心「哪些节次被占用」，不依赖作息钟点，因此不需要
 * `PlanSettings`。
 *
 * 口径：
 * - 早课为 1-2 节，晚课为 9-12 节；计数单位为「被占用的节次」。
 * - `evening_free` 表示该天 9-12 节无课；`free_day` 表示该天完全无课。
 * - `week` 给定时只统计该周生效的课程；周次未解析（空）的课程按全学期计入。
 */

import type { DayMetrics, PlanItem, PlanMetrics } from "../models/schemas.js";

const EARLY_PERIODS: ReadonlySet<number> = new Set([1, 2]);
const EVENING_PERIODS: ReadonlySet<number> = new Set([9, 10, 11, 12]);
const MAX_PERIOD = 12;

function activeInWeek(item: PlanItem, week: number | null | undefined): boolean {
  if (week === null || week === undefined) {
    return true;
  }
  if (item.weeks.length === 0) {
    return true;
  }
  return item.weeks.includes(week);
}

function occupiedByWeekday(
  items: readonly PlanItem[],
): Map<number, Set<number>> {
  const occupied = new Map<number, Set<number>>();
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    occupied.set(weekday, new Set());
  }
  for (const item of items) {
    for (const slot of item.time_slots) {
      const bucket = occupied.get(slot.weekday);
      if (bucket === undefined) {
        continue;
      }
      const end = Math.min(slot.start_period + slot.duration, MAX_PERIOD + 1);
      for (let period = slot.start_period; period < end; period += 1) {
        bucket.add(period);
      }
    }
  }
  return occupied;
}

/**
 * 计算逐日占用、早/晚课节数、最早/最晚节次与汇总。
 * 相同输入始终返回相同结果。
 */
export function computeMetrics(
  items: readonly PlanItem[],
  week?: number | null,
): PlanMetrics {
  const active = items.filter((item) => activeInWeek(item, week));
  const occupied = occupiedByWeekday(active);

  const days: DayMetrics[] = [];
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const periods = [...(occupied.get(weekday) ?? new Set<number>())].sort(
      (a, b) => a - b,
    );
    const earlyCount = periods.filter((period) =>
      EARLY_PERIODS.has(period),
    ).length;
    const lateCount = periods.filter((period) =>
      EVENING_PERIODS.has(period),
    ).length;
    days.push({
      weekday,
      occupied_periods: periods,
      early_count: earlyCount,
      late_count: lateCount,
      earliest_period: periods.length > 0 ? periods[0] : null,
      latest_period: periods.length > 0 ? periods[periods.length - 1] : null,
      evening_free: lateCount === 0,
      free_day: periods.length === 0,
    });
  }

  const totalCredit = active.reduce((sum, item) => sum + item.credit, 0);
  return {
    days,
    evening_free_weekdays: days
      .filter((day) => day.evening_free)
      .map((day) => day.weekday),
    free_weekdays: days
      .filter((day) => day.free_day)
      .map((day) => day.weekday),
    total_early: days.reduce((sum, day) => sum + day.early_count, 0),
    total_late: days.reduce((sum, day) => sum + day.late_count, 0),
    total_credit: roundHalfEven(totalCredit * 100) / 100,
  };
}

/** Python `round(value, digits)` 的 half-even 近似（指标只用到 2 位）。 */
function roundHalfEven(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) {
    return floor;
  }
  if (diff > 0.5) {
    return floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
}
