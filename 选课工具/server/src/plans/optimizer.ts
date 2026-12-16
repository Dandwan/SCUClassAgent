/**
 * 通用确定性优化器（移植自 `backend/plans/optimizer.py`）。
 *
 * 输入候选 `PlanItem` 列表与 `OptimizeConstraints`，输出一组满足硬约束的
 * 课程组合与派生指标。算法为「按偏好得分排序的贪心 + 剪枝」：
 *
 * - 硬约束：周次/节次冲突、`forbidden_periods`、`max_early`、`max_late`、
 *   `min_credit` / `max_credit`。
 * - 软目标：`preferred_categories`、`preferred_keywords`、热度代理
 *   （`(capacity - remaining) / capacity` 的选课需求占比）按权重累加。
 * - 结果确定、可复现；贪心不保证全局最优，notes 始终附带该说明。
 *
 * 纯函数，不读写存储、不发起网络请求；`apply` 写回由 `plans/tools.ts` 负责。
 */

import type {
  OptimizeConstraints,
  OptimizeResult,
  PlanConflict,
  PlanItem,
} from "../models/schemas.js";
import { computeMetrics } from "./metrics.js";

export const DEFAULT_WEIGHTS: Readonly<Record<string, number>> = Object.freeze({
  category: 2.0,
  keyword: 1.5,
  popularity: 1.0,
});

const EARLY_PERIODS: ReadonlySet<number> = new Set([1, 2]);
const EVENING_PERIODS: ReadonlySet<number> = new Set([9, 10, 11, 12]);
const MAX_PERIOD = 12;

function ident(item: PlanItem): string {
  return `${item.course_code}/${item.seq_code}`;
}

/** 每个星期被占用的节次集合（节次上限截断到第 12 节）。 */
function periodsByWeekday(item: PlanItem): Map<number, Set<number>> {
  const byDay = new Map<number, Set<number>>();
  for (const slot of item.time_slots) {
    const end = Math.min(slot.start_period + slot.duration, MAX_PERIOD + 1);
    const bucket = byDay.get(slot.weekday) ?? new Set<number>();
    for (let period = slot.start_period; period < end; period += 1) {
      bucket.add(period);
    }
    byDay.set(slot.weekday, bucket);
  }
  return byDay;
}

function hasAny(values: ReadonlySet<number>, target: ReadonlySet<number>): boolean {
  for (const value of target) {
    if (values.has(value)) {
      return true;
    }
  }
  return false;
}

function countIn(item: PlanItem, target: ReadonlySet<number>): number {
  let count = 0;
  for (const periods of periodsByWeekday(item).values()) {
    for (const period of periods) {
      if (target.has(period)) {
        count += 1;
      }
    }
  }
  return count;
}

function earlyCount(item: PlanItem): number {
  return countIn(item, EARLY_PERIODS);
}

function lateCount(item: PlanItem): number {
  return countIn(item, EVENING_PERIODS);
}

/** 任一方周次未解析（空）时视为任意周，避免漏报冲突。 */
function weeksOverlap(first: readonly number[], second: readonly number[]): boolean {
  if (first.length === 0 || second.length === 0) {
    return true;
  }
  const firstSet = new Set(first);
  return second.some((week) => firstSet.has(week));
}

/** 两门课程在共享周内的首个节次冲突：`[星期, 重叠节次]`。 */
function conflict(
  first: PlanItem,
  second: PlanItem,
): [number, number[]] | null {
  if (!weeksOverlap(first.weeks, second.weeks)) {
    return null;
  }
  const firstDays = periodsByWeekday(first);
  const secondDays = periodsByWeekday(second);
  const sharedDays = [...firstDays.keys()]
    .filter((weekday) => secondDays.has(weekday))
    .sort((a, b) => a - b);
  for (const weekday of sharedDays) {
    const overlap = [...firstDays.get(weekday)!]
      .filter((period) => secondDays.get(weekday)!.has(period))
      .sort((a, b) => a - b);
    if (overlap.length > 0) {
      return [weekday, overlap];
    }
  }
  return null;
}

/** 列出所有两两时间冲突（与是否可选中无关）。 */
export function findConflicts(items: readonly PlanItem[]): PlanConflict[] {
  const results: PlanConflict[] = [];
  for (let index = 0; index < items.length; index += 1) {
    for (let other = index + 1; other < items.length; other += 1) {
      const hit = conflict(items[index], items[other]);
      if (hit === null) {
        continue;
      }
      results.push({
        course_a: ident(items[index]),
        course_b: ident(items[other]),
        weekday: hit[0],
        overlap_periods: hit[1],
      });
    }
  }
  return results;
}

function violatesForbidden(
  item: PlanItem,
  forbidden: Readonly<Record<string, readonly number[]>>,
): boolean {
  const entries = Object.entries(forbidden ?? {});
  if (entries.length === 0) {
    return false;
  }
  for (const [weekday, periods] of periodsByWeekday(item)) {
    const banned = new Set(forbidden[String(weekday)] ?? []);
    if (banned.size > 0 && hasAny(periods, banned)) {
      return true;
    }
  }
  return false;
}

function effectiveWeights(
  constraints: OptimizeConstraints,
): Record<string, number> {
  const weights: Record<string, number> = { ...DEFAULT_WEIGHTS };
  for (const [key, value] of Object.entries(constraints.weights ?? {})) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      weights[key] = value;
    }
  }
  return weights;
}

function scoreItem(
  item: PlanItem,
  constraints: OptimizeConstraints,
  weights: Readonly<Record<string, number>>,
): number {
  let score = 0.0;

  const categories = new Set(constraints.preferred_categories ?? []);
  if (
    categories.size > 0 &&
    (categories.has(item.course_category) ||
      categories.has(item.course_category2))
  ) {
    score += weights.category ?? 0.0;
  }

  const keywords = (constraints.preferred_keywords ?? []).filter(Boolean);
  const loweredName = item.name.toLowerCase();
  if (keywords.some((keyword) => loweredName.includes(keyword.toLowerCase()))) {
    score += weights.keyword ?? 0.0;
  }

  if (item.capacity > 0) {
    const demand = (item.capacity - item.remaining) / item.capacity;
    score += (weights.popularity ?? 0.0) * Math.min(1.0, Math.max(0.0, demand));
  }

  return score;
}

/** Python `round(value, digits)` 的 half-even 近似。 */
function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) {
    return 0.0;
  }
  const factor = 10 ** digits;
  return roundHalfEven(value * factor) / factor + 0;
}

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

function compareCodes(first: PlanItem, second: PlanItem): number {
  if (first.course_code !== second.course_code) {
    return first.course_code < second.course_code ? -1 : 1;
  }
  if (first.seq_code !== second.seq_code) {
    return first.seq_code < second.seq_code ? -1 : 1;
  }
  return 0;
}

/**
 * 从候选中贪心挑选满足硬约束的课程组合。
 *
 * `feasible` 表示是否满足全部硬约束；即使不可行也会返回已选部分，便于调用方
 * 判断缺口。
 */
export function optimize(
  candidates: readonly PlanItem[],
  constraints: OptimizeConstraints,
): OptimizeResult {
  const minCredit = constraints.min_credit ?? null;
  const maxCredit = constraints.max_credit ?? null;
  if (minCredit !== null && maxCredit !== null && minCredit > maxCredit) {
    return {
      candidates_considered: candidates.length,
      selected: [],
      metrics: computeMetrics([]),
      score: 0.0,
      feasible: false,
      applied: false,
      notes: ["学分下限大于上限，约束不可满足"],
    };
  }

  const weights = effectiveWeights(constraints);
  const scored = candidates.map(
    (item) => [scoreItem(item, constraints, weights), item] as const,
  );
  // 确定性排序：得分降序，同分按课程号/课序号。
  scored.sort((a, b) => {
    if (a[0] !== b[0]) {
      return b[0] - a[0];
    }
    return compareCodes(a[1], b[1]);
  });

  const selected: PlanItem[] = [];
  const selectedCodes = new Set<string>();
  let earlyTotal = 0;
  let lateTotal = 0;
  let creditTotal = 0.0;
  let scoreTotal = 0.0;
  let pruned = 0;

  for (const [score, item] of scored) {
    // 同一门课程只取一个课序号。
    if (selectedCodes.has(item.course_code)) {
      pruned += 1;
      continue;
    }
    if (violatesForbidden(item, constraints.forbidden_periods ?? {})) {
      pruned += 1;
      continue;
    }

    const early = earlyCount(item);
    const late = lateCount(item);
    if (
      constraints.max_early !== null &&
      constraints.max_early !== undefined &&
      earlyTotal + early > constraints.max_early
    ) {
      pruned += 1;
      continue;
    }
    if (
      constraints.max_late !== null &&
      constraints.max_late !== undefined &&
      lateTotal + late > constraints.max_late
    ) {
      pruned += 1;
      continue;
    }
    if (maxCredit !== null && creditTotal + item.credit > maxCredit + 1e-9) {
      pruned += 1;
      continue;
    }
    if (selected.some((chosen) => conflict(item, chosen) !== null)) {
      pruned += 1;
      continue;
    }

    selected.push(item);
    selectedCodes.add(item.course_code);
    earlyTotal += early;
    lateTotal += late;
    creditTotal += item.credit;
    scoreTotal += score;
  }

  const notes = ["贪心 + 剪枝的启发式结果，不保证全局最优"];
  if (pruned) {
    notes.push(
      `剪枝跳过 ${pruned} 个候选（课程重复/时段禁用/早晚上限/学分上限/时间冲突）`,
    );
  }
  if (candidates.length === 0) {
    notes.push("没有候选课程");
  }

  let feasible = true;
  if (minCredit !== null && creditTotal < minCredit - 1e-9) {
    feasible = false;
    notes.push(
      `已选学分 ${roundTo(creditTotal, 2)} 低于下限 ${minCredit}，当前约束下不可行`,
    );
  }
  if (maxCredit !== null && creditTotal > maxCredit + 1e-9) {
    feasible = false;
  }

  return {
    candidates_considered: candidates.length,
    selected,
    metrics: computeMetrics(selected),
    score: roundTo(scoreTotal, 4),
    feasible,
    applied: false,
    notes,
  };
}
