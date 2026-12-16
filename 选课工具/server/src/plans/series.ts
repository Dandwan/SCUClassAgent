/**
 * 模拟课表周序列（移植自 `backend/plans/series.py`，任务 010 s4）。
 *
 * 为前端双轴统计图提供只读、确定性的 day × period × metric 周序列：
 *
 * - `day`：`all` 或 `1`–`7`；`period`：`all`/`morning`/`afternoon`/`evening`；
 *   `metric`：`stress`/`periods`/`full_probability`。
 * - 周次取 `weeks=1..maxWeek`，按课程周次过滤；周次为空（解析失败）按全学期计入。
 * - `all` 维为各星期 / 各窗口的平均值。
 * - 不访问教务、不使用随机数；同一计划与设置始终得到相同数值。
 *
 * 口径复用 `analysis.ts`：单课选中概率、压力权重与「连续节次 / 跨校区」口径。
 */

import type {
  Plan,
  PlanItem,
  PlanSeries,
  PlanSeriesResponse,
  PlanSettings,
  StressWeights,
} from "../models/schemas.js";
import { selectionProbability } from "./analysis.js";
import { applyEligibility } from "./eligibility.js";
import { maxWeek } from "./weeks.js";

export const DAY_ALL = "all";
export const PERIOD_ALL = "all";

type DayKey = PlanSeries["day"];
type PeriodKey = PlanSeries["period"];
type MetricKey = PlanSeries["metric"];

export const VALID_DAYS: readonly DayKey[] = Object.freeze([
  "all",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
]);
export const VALID_PERIODS: readonly PeriodKey[] = Object.freeze([
  "all",
  "morning",
  "afternoon",
  "evening",
]);
export const VALID_METRICS: readonly MetricKey[] = Object.freeze([
  "stress",
  "periods",
  "full_probability",
]);

const UNITS: Readonly<Record<MetricKey, string>> = Object.freeze({
  stress: "score",
  periods: "periods",
  full_probability: "probability",
});

const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];
const MAX_PERIOD = 12;
const EARLY_PERIODS: readonly number[] = [1, 2];
const LATE_PERIODS: readonly number[] = [9, 10, 11, 12];

// 压力 / 期望节次的统计窗口。
const PERIOD_SETS: Readonly<Record<PeriodKey, readonly number[]>> = Object.freeze({
  all: rangeInclusive(1, MAX_PERIOD),
  morning: rangeInclusive(1, 4),
  afternoon: rangeInclusive(5, 8),
  evening: rangeInclusive(9, 12),
});

// 「满课」的统计窗口：与 analysis.full_day_probability 的 1-8 节定义对齐。
const FULL_SETS: Readonly<Record<PeriodKey, readonly number[]>> = Object.freeze({
  all: rangeInclusive(1, 8),
  morning: rangeInclusive(1, 4),
  afternoon: rangeInclusive(5, 8),
  evening: rangeInclusive(9, 12),
});

function rangeInclusive(start: number, end: number): number[] {
  const result: number[] = [];
  for (let value = start; value <= end; value += 1) {
    result.push(value);
  }
  return result;
}

// ── 查询参数 ─────────────────────────────────────────────────

/**
 * 解析重复参数或逗号分隔参数；缺省返回全部允许值。
 * @throws 维度取值非法时抛出错误。
 */
function resolveTokens<T extends string>(
  values: readonly string[] | null | undefined,
  allowed: readonly T[],
  label: string,
): T[] {
  if (values === null || values === undefined || values.length === 0) {
    return [...allowed];
  }

  const resolved: T[] = [];
  for (const raw of values) {
    for (const piece of String(raw).split(",")) {
      const token = piece.trim();
      if (token.length === 0) {
        continue;
      }
      if (!(allowed as readonly string[]).includes(token)) {
        throw new Error(
          `未知的${label}：${token}（可选 ${allowed.join(", ")}）`,
        );
      }
      const typed = token as T;
      if (!resolved.includes(typed)) {
        resolved.push(typed);
      }
    }
  }
  return resolved.length > 0 ? resolved : [...allowed];
}

// ── 单周 / 单日覆盖 ──────────────────────────────────────────

interface DayEntry {
  probability: number;
  covered: Set<number>;
  campus: string;
  order: number;
}

/** 给定周次时过滤课程；周次未解析视为全学期生效。 */
function activeInWeek(item: PlanItem, week: number): boolean {
  return item.weeks.length === 0 || item.weeks.includes(week);
}

/** 返回某天可占用节次的课程项。 */
function dayEntries(items: readonly PlanItem[], weekday: number): DayEntry[] {
  const entries: DayEntry[] = [];
  items.forEach((item, order) => {
    const probability = selectionProbability(item);
    if (probability <= 0.0) {
      return;
    }
    const covered = new Set<number>();
    for (const slot of item.time_slots) {
      if (slot.weekday !== weekday) {
        continue;
      }
      const end = Math.min(slot.start_period + slot.duration, MAX_PERIOD + 1);
      for (let period = slot.start_period; period < end; period += 1) {
        covered.add(period);
      }
    }
    if (covered.size > 0) {
      entries.push({
        probability,
        covered,
        campus: item.campus ?? "",
        order,
      });
    }
  });
  return entries;
}

/** 指定节次集合全部空闲的概率（相关课程独立未被选中）。 */
function freeProbability(
  entries: readonly DayEntry[],
  periods: readonly number[],
): number {
  const target = new Set(periods);
  let result = 1.0;
  for (const entry of entries) {
    if (intersects(entry.covered, target)) {
      result *= 1.0 - entry.probability;
    }
  }
  return result;
}

function intersects(first: ReadonlySet<number>, second: ReadonlySet<number>): boolean {
  const [small, large] = first.size <= second.size ? [first, second] : [second, first];
  for (const value of small) {
    if (large.has(value)) {
      return true;
    }
  }
  return false;
}

/** 节次至少被一门选中课程覆盖的概率。 */
function periodProbability(entries: readonly DayEntry[], period: number): number {
  return 1.0 - freeProbability(entries, [period]);
}

function expectedPeriods(
  entries: readonly DayEntry[],
  periods: readonly number[],
): number {
  return periods.reduce(
    (total, period) => total + periodProbability(entries, period),
    0,
  );
}

/** 每个节次的代表校区：覆盖课程中概率最高者（同概率取原顺序更早者）。 */
function campusByPeriod(
  entries: readonly DayEntry[],
  periods: readonly number[],
): Map<number, string> {
  const target = new Set(periods);
  const campuses = new Map<number, string>();
  const bestProbability = new Map<number, number>();
  const bestOrder = new Map<number, number>();
  for (const entry of entries) {
    for (const period of entry.covered) {
      if (!target.has(period)) {
        continue;
      }
      const current = bestProbability.get(period);
      if (
        current === undefined ||
        entry.probability > current ||
        (entry.probability === current &&
          entry.order < (bestOrder.get(period) ?? Number.POSITIVE_INFINITY))
      ) {
        bestProbability.set(period, entry.probability);
        bestOrder.set(period, entry.order);
        campuses.set(period, entry.campus);
      }
    }
  }
  return campuses;
}

/** 窗口内期望压力，复用分析引擎的权重与连续/跨校区口径。 */
function expectedStress(
  entries: readonly DayEntry[],
  periods: readonly number[],
  weights: StressWeights,
): number {
  const window = [...periods].sort((a, b) => a - b);
  let stress = weights.per_period * expectedPeriods(entries, window);

  const early = window.filter((period) => EARLY_PERIODS.includes(period));
  if (early.length > 0) {
    stress +=
      weights.early_penalty * (1.0 - freeProbability(entries, early));
  }

  const late = window.filter((period) => LATE_PERIODS.includes(period));
  if (late.length > 0) {
    stress += weights.late_penalty * (1.0 - freeProbability(entries, late));
  }

  const campuses = campusByPeriod(entries, window);
  for (let index = 0; index + 1 < window.length; index += 1) {
    const first = window[index];
    const second = window[index + 1];
    if (second !== first + 1) {
      continue;
    }
    // P(两节都占用) = q1 + q2 - 1 + P(两节都空闲)。
    let both =
      1.0 -
      freeProbability(entries, [first]) -
      freeProbability(entries, [second]) +
      freeProbability(entries, [first, second]);
    both = Math.min(1.0, Math.max(0.0, both));
    stress += weights.consecutive_penalty * both;
    if ((campuses.get(first) ?? "") !== (campuses.get(second) ?? "")) {
      stress += weights.campus_transfer_penalty * both;
    }
  }
  return stress;
}

/** 窗口内全部节次均被覆盖的概率（各节次覆盖概率的乘积近似）。 */
function fullProbability(
  entries: readonly DayEntry[],
  periodKey: PeriodKey,
): number {
  let result = 1.0;
  for (const period of FULL_SETS[periodKey]) {
    result *= periodProbability(entries, period);
  }
  return result;
}

function dayValue(
  entries: readonly DayEntry[],
  periodKey: PeriodKey,
  metric: MetricKey,
  weights: StressWeights,
): number {
  if (metric === "periods") {
    return expectedPeriods(entries, PERIOD_SETS[periodKey]);
  }
  if (metric === "stress") {
    return expectedStress(entries, PERIOD_SETS[periodKey], weights);
  }
  return fullProbability(entries, periodKey);
}

/** 四舍五入到 4 位；把 NaN/Inf 与 -0.0 归一为有限值。 */
function round4(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.0;
  }
  const factor = 10000;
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

// ── 入口 ─────────────────────────────────────────────────────

/**
 * 计算计划的周序列。
 *
 * @param days / periods / metrics 可选的 day × period × metric 维度；缺省返回全部组合。
 * @throws 维度取值非法时抛出错误。
 */
export function buildPlanSeries(
  plan: Plan,
  planSettings: PlanSettings,
  days?: readonly DayKey[] | null,
  periods?: readonly PeriodKey[] | null,
  metrics?: readonly MetricKey[] | null,
): PlanSeriesResponse {
  const dayKeys = resolveTokens(days, VALID_DAYS, " day");
  const periodKeys = resolveTokens(periods, VALID_PERIODS, " period");
  const metricKeys = resolveTokens(metrics, VALID_METRICS, " metric");

  // 资格会改变单课概率（余量/冲突），与分析引擎保持一致；在副本上计算，
  // 不修改调用方持有的计划对象。
  const items = applyEligibility(
    plan.items.map((item) => structuredClone(item)),
    planSettings,
  );
  const weeks = rangeInclusive(1, maxWeek(items));
  const weights = planSettings.stress_weights;

  const entriesByWeek = weeks.map((week) => {
    const active = items.filter((item) => activeInWeek(item, week));
    const byDay = new Map<number, DayEntry[]>();
    for (const weekday of WEEKDAYS) {
      byDay.set(weekday, dayEntries(active, weekday));
    }
    return byDay;
  });

  const series: PlanSeries[] = [];
  for (const day of dayKeys) {
    for (const period of periodKeys) {
      for (const metric of metricKeys) {
        const values: number[] = [];
        for (const byDay of entriesByWeek) {
          let raw: number;
          if (day === DAY_ALL) {
            raw =
              WEEKDAYS.reduce(
                (total, weekday) =>
                  total + dayValue(byDay.get(weekday)!, period, metric, weights),
                0,
              ) / WEEKDAYS.length;
          } else {
            raw = dayValue(byDay.get(Number(day))!, period, metric, weights);
          }
          values.push(round4(raw));
        }
        series.push({
          day,
          period,
          metric,
          unit: UNITS[metric],
          values,
        });
      }
    }
  }

  return { plan_id: plan.id, weeks, series };
}
