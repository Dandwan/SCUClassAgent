/**
 * 模拟课表分析引擎（移植自 `backend/plans/analysis.py`）。
 *
 * 纯函数、可复现的确定性分析：
 * - 固定随机种子 42，自实现 PRNG（Mulberry32）。同一计划与设置重复调用得到
 *   相同数值结果（`generated_at` 除外）。数值不要求与 Python 逐位相同。
 * - 单课按「余量估算」概率独立抽选，蒙特卡洛聚合每日期望/分位/满课/自由时间。
 * - 压力为可解释加权模型，权重来自 `PlanSettings.stress_weights`。
 * - 周次折线按课程周次过滤后统计；解析失败的课程按全学期计入并在 notes 标注。
 * - 冲突检测不依赖概率，直接判断同天节次重叠。
 * - 每若干次迭代 `await setImmediate` 让出事件循环，避免阻塞 Node 单线程。
 *   本模块只读、不发起网络请求。
 */

import { settings as appSettings } from "../config.js";
import type {
  DayAnalysis,
  Plan,
  PlanAnalysis,
  PlanConflict,
  PlanItem,
  PlanItemEligibility,
  PlanSettings,
  PeriodTime,
  StressWeights,
  WeekPoint,
} from "../models/schemas.js";
import { applyEligibility, buildEligibility } from "./eligibility.js";
import { maxWeek } from "./weeks.js";

export const RANDOM_SEED = 42;
export const MIN_ITERATIONS = 1;
export const MAX_ITERATIONS = 5000;
/** 默认每多少次迭代让出一次事件循环。 */
export const ANALYSIS_YIELD_INTERVAL = 200;

const MORNING_PERIODS: readonly number[] = [1, 2, 3, 4];
const AFTERNOON_PERIODS: readonly number[] = [5, 6, 7, 8];
const EVENING_PERIODS: readonly number[] = [9, 10, 11, 12];
const FULL_DAY_PERIODS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];

const MINUTES_PER_DAY = 24 * 60;

const WEEKDAY_NAMES: Readonly<Record<number, string>> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

export interface AnalyzeOptions {
  /** 每多少次迭代让出一次事件循环；<=0 表示不让出。默认 200。 */
  yieldEvery?: number;
  /** 每次让出后调用（便于测试确认分片生效）。 */
  onYield?: () => void;
}

function nowIso(): string {
  const iso = new Date().toISOString();
  const withoutZ = iso.endsWith("Z") ? iso.slice(0, -1) : iso;
  const [datePart, timePart = "00:00:00"] = withoutZ.split("T");
  const [clock, millis = "000"] = timePart.split(".");
  return `${datePart}T${clock}.${millis.padEnd(3, "0")}000+00:00`;
}

// ── 概率与基础换算 ───────────────────────────────────────────

/**
 * 单课被抽中的概率（余量估算，不是真实中签率）。
 *
 * - 真实课表来源视为已选中（1.0）。
 * - 锁定/必选/强制按契约语义保持选中（1.0）。
 * - 不可选为 0.0；容量 <=0 为 0.0。
 * - 直选式按余量正负取 1.0/0.0。
 * - 其余按 clamp(remaining / enrolled, 0, 1)；enrolled <=0 时用
 *   `capacity - remaining` 回退估算已选人数（任务 014 s3），回退后仍 <=0 返回 1.0。
 */
export function selectionProbability(item: PlanItem): number {
  if (
    item.forced ||
    item.source === "schedule" ||
    item.locked ||
    item.required
  ) {
    return 1.0;
  }
  if (!item.selectable) {
    return 0.0;
  }
  if (item.capacity <= 0) {
    return 0.0;
  }
  if (item.selection_mode.includes("直选")) {
    return item.remaining > 0 ? 1.0 : 0.0;
  }
  const enrolled =
    item.enrolled > 0
      ? item.enrolled
      : Math.max(0, item.capacity - item.remaining);
  if (enrolled <= 0) {
    return 1.0;
  }
  return Math.min(1.0, Math.max(0.0, item.remaining / enrolled));
}

function parseHm(value: string): number {
  const [hour, minute] = value.split(":", 2);
  return Number(hour) * 60 + Number(minute);
}

/** 设置未带作息时回退配置中的 12 节默认作息。 */
function effectivePeriods(planSettings: PlanSettings): PeriodTime[] {
  if (planSettings.periods.length > 0) {
    return planSettings.periods.map((period) => ({ ...period }));
  }
  return appSettings.defaultPeriodTimes.map((period) => ({
    period: period.period,
    start: period.start,
    end: period.end,
  }));
}

function periodMinutes(
  periods: readonly PeriodTime[],
): Map<number, [number, number]> {
  const result = new Map<number, [number, number]>();
  for (const period of periods) {
    result.set(period.period, [parseHm(period.start), parseHm(period.end)]);
  }
  return result;
}

// ── 单日指标 ─────────────────────────────────────────────────

/**
 * 单日压力：per_period*课时数 + early_penalty + late_penalty +
 * consecutive_penalty*Σ(L-1) + campus_transfer_penalty*相邻课校区变化次数。
 */
export function computeStress(
  occupied: ReadonlyMap<number, string>,
  weights: StressWeights,
): [number, number] {
  const count = occupied.size;
  let stress = weights.per_period * count;

  if (occupied.has(1) || occupied.has(2)) {
    stress += weights.early_penalty;
  }
  if (EVENING_PERIODS.some((period) => occupied.has(period))) {
    stress += weights.late_penalty;
  }

  let consecutive = 0;
  let transfers = 0;
  for (let period = 1; period < 12; period += 1) {
    const current = occupied.get(period);
    const next = occupied.get(period + 1);
    if (current !== undefined && next !== undefined) {
      consecutive += 1;
      if (current !== next) {
        transfers += 1;
      }
    }
  }

  stress += weights.consecutive_penalty * consecutive;
  stress += weights.campus_transfer_penalty * transfers;
  return [count, stress];
}

/**
 * 计算（午休、晚餐、过夜自由）分钟数。
 *
 * - 午休：上午末节结束 → 下午首节开始；任一端无课为 null。
 * - 晚餐：下午末节结束 → 晚上首节开始；任一端无课为 null。
 * - 过夜：当天末节结束 → 次日首节开始 − sleep_wash，跨午夜计算且不小于 0；
 *   任一端无课为 null。
 */
function computeWindows(
  today: ReadonlyMap<number, string>,
  tomorrow: ReadonlyMap<number, string>,
  times: ReadonlyMap<number, [number, number]>,
  sleepWashMinutes: number,
): [number | null, number | null, number | null] {
  const morning = [...today.keys()].filter((period) =>
    MORNING_PERIODS.includes(period),
  );
  const afternoon = [...today.keys()].filter((period) =>
    AFTERNOON_PERIODS.includes(period),
  );
  const evening = [...today.keys()].filter((period) =>
    EVENING_PERIODS.includes(period),
  );

  let lunch: number | null = null;
  if (morning.length > 0 && afternoon.length > 0) {
    lunch =
      requiredTime(times, Math.min(...afternoon))[0] -
      requiredTime(times, Math.max(...morning))[1];
  }

  let dinner: number | null = null;
  if (afternoon.length > 0 && evening.length > 0) {
    dinner =
      requiredTime(times, Math.min(...evening))[0] -
      requiredTime(times, Math.max(...afternoon))[1];
  }

  let overnight: number | null = null;
  if (today.size > 0 && tomorrow.size > 0) {
    const gap =
      requiredTime(times, Math.min(...tomorrow.keys()))[0] +
      MINUTES_PER_DAY -
      requiredTime(times, Math.max(...today.keys()))[1];
    overnight = Math.max(0, gap - sleepWashMinutes);
  }

  return [lunch, dinner, overnight];
}

function requiredTime(
  times: ReadonlyMap<number, [number, number]>,
  period: number,
): [number, number] {
  const value = times.get(period);
  if (value === undefined) {
    throw new Error(`缺少第 ${period} 节作息时间`);
  }
  return value;
}

type DaySlot = [index: number, start: number, duration: number, campus: string];

/** 按选中的课程项构造某天的节次→校区映射（冲突时先出现者为准）。 */
function buildOccupied(
  daySlots: readonly DaySlot[],
  included: readonly boolean[],
): Map<number, string> {
  const occupied = new Map<number, string>();
  for (const [index, start, duration, campus] of daySlots) {
    if (!included[index]) {
      continue;
    }
    const end = Math.min(start + duration, 13);
    for (let period = start; period < end; period += 1) {
      if (!occupied.has(period)) {
        occupied.set(period, campus);
      }
    }
  }
  return occupied;
}

// ── 蒙特卡洛 ─────────────────────────────────────────────────

interface Accumulator {
  periodSamples: number[][];
  stressSamples: number[][];
  fullCounts: number[];
  lunchSamples: number[][];
  dinnerSamples: number[][];
  overnightSamples: number[][];
}

function emptyAccumulator(): Accumulator {
  return {
    periodSamples: Array.from({ length: 7 }, () => []),
    stressSamples: Array.from({ length: 7 }, () => []),
    fullCounts: Array.from({ length: 7 }, () => 0),
    lunchSamples: Array.from({ length: 7 }, () => []),
    dinnerSamples: Array.from({ length: 7 }, () => []),
    overnightSamples: Array.from({ length: 7 }, () => []),
  };
}

/** Mulberry32：固定种子的自实现 PRNG，可复现、无外部依赖。 */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

async function simulate(
  items: readonly PlanItem[],
  probabilities: readonly number[],
  iterations: number,
  times: ReadonlyMap<number, [number, number]>,
  weights: StressWeights,
  sleepWashMinutes: number,
  collectWindows: boolean,
  options: AnalyzeOptions,
): Promise<Accumulator> {
  const daySlots = new Map<number, DaySlot[]>();
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    daySlots.set(weekday, []);
  }
  items.forEach((item, index) => {
    for (const slot of item.time_slots) {
      daySlots.get(slot.weekday)?.push([
        index,
        slot.start_period,
        slot.duration,
        item.campus,
      ]);
    }
  });

  const accumulator = emptyAccumulator();
  const rng = createRng(RANDOM_SEED);
  const yieldEvery = options.yieldEvery ?? ANALYSIS_YIELD_INTERVAL;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const included = probabilities.map((probability) => rng() < probability);
    const occupiedMaps = new Map<number, Map<number, string>>();
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      occupiedMaps.set(
        weekday,
        buildOccupied(daySlots.get(weekday) ?? [], included),
      );
    }

    for (let weekday = 1; weekday <= 7; weekday += 1) {
      const occupied = occupiedMaps.get(weekday)!;
      const [count, stress] = computeStress(occupied, weights);
      accumulator.periodSamples[weekday - 1].push(count);
      accumulator.stressSamples[weekday - 1].push(stress);

      if (FULL_DAY_PERIODS.every((period) => occupied.has(period))) {
        accumulator.fullCounts[weekday - 1] += 1;
      }

      if (collectWindows) {
        const nextWeekday = weekday < 7 ? weekday + 1 : 1;
        const [lunch, dinner, overnight] = computeWindows(
          occupied,
          occupiedMaps.get(nextWeekday)!,
          times,
          sleepWashMinutes,
        );
        if (lunch !== null) {
          accumulator.lunchSamples[weekday - 1].push(lunch);
        }
        if (dinner !== null) {
          accumulator.dinnerSamples[weekday - 1].push(dinner);
        }
        if (overnight !== null) {
          accumulator.overnightSamples[weekday - 1].push(overnight);
        }
      }
    }

    if (yieldEvery > 0 && (iteration + 1) % yieldEvery === 0) {
      await yieldToEventLoop();
      options.onYield?.();
    }
  }

  return accumulator;
}

/** Python `round(value, digits)` 的 half-even 近似，并把非有限值归一为 0。 */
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

/** nearest-rank 的 80 分位。 */
function p80(values: readonly number[]): number {
  if (values.length === 0) {
    return 0.0;
  }
  const ordered = [...values].sort((a, b) => a - b);
  let rank = Math.max(1, Math.ceil(0.8 * ordered.length));
  rank = Math.min(rank, ordered.length);
  return ordered[rank - 1];
}

/** 可选窗口的均值（四舍五入为整数）；无样本返回 null。 */
function meanInt(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  return roundHalfEven(total / values.length);
}

function buildDays(
  accumulator: Accumulator,
  iterations: number,
  napSufficientMinutes: number,
): DayAnalysis[] {
  const days: DayAnalysis[] = [];
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const lunch = accumulator.lunchSamples[weekday - 1];
    let napProbability: number | null = null;
    if (lunch.length > 0) {
      const sufficient = lunch.filter(
        (value) => value >= napSufficientMinutes,
      ).length;
      napProbability = roundTo(sufficient / lunch.length, 4);
    }

    days.push({
      weekday,
      expected_periods: roundTo(
        sum(accumulator.periodSamples[weekday - 1]) / iterations,
        4,
      ),
      periods_p80: roundTo(p80(accumulator.periodSamples[weekday - 1]), 4),
      expected_stress: roundTo(
        sum(accumulator.stressSamples[weekday - 1]) / iterations,
        4,
      ),
      stress_p80: roundTo(p80(accumulator.stressSamples[weekday - 1]), 4),
      full_day_probability: roundTo(
        accumulator.fullCounts[weekday - 1] / iterations,
        4,
      ),
      lunch_window_minutes: meanInt(lunch),
      dinner_window_minutes: meanInt(
        accumulator.dinnerSamples[weekday - 1],
      ),
      overnight_free_minutes: meanInt(
        accumulator.overnightSamples[weekday - 1],
      ),
      nap_sufficient_probability: napProbability,
    });
  }
  return days;
}

function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    total += value;
  }
  return total;
}

async function buildWeeks(
  items: readonly PlanItem[],
  probabilities: readonly number[],
  iterations: number,
  times: ReadonlyMap<number, [number, number]>,
  weights: StressWeights,
  sleepWashMinutes: number,
  totalWeeks: number,
  options: AnalyzeOptions,
): Promise<WeekPoint[]> {
  const points: WeekPoint[] = [];
  for (let week = 1; week <= totalWeeks; week += 1) {
    const active = items
      .map((item, index) => (item.weeks.length === 0 || item.weeks.includes(week) ? index : -1))
      .filter((index) => index >= 0);
    if (active.length === 0) {
      points.push({
        week,
        daily_avg_stress: 0.0,
        weekly_total_stress: 0.0,
        expected_periods: 0.0,
      });
      continue;
    }

    const accumulator = await simulate(
      active.map((index) => items[index]),
      active.map((index) => probabilities[index]),
      iterations,
      times,
      weights,
      sleepWashMinutes,
      false,
      options,
    );
    const totalPeriods = sum(
      accumulator.periodSamples.map((samples) => sum(samples)),
    );
    const totalStress = sum(
      accumulator.stressSamples.map((samples) => sum(samples)),
    );
    points.push({
      week,
      daily_avg_stress: roundTo(totalStress / (iterations * 7), 4),
      weekly_total_stress: roundTo(totalStress / iterations, 4),
      expected_periods: roundTo(totalPeriods / (iterations * 7), 4),
    });
  }
  return points;
}

// ── 周次折线与冲突 ───────────────────────────────────────────

function itemIdent(item: PlanItem): string {
  return `${item.course_code}/${item.seq_code}`;
}

function periodsByDay(item: PlanItem): Map<number, Set<number>> {
  const byDay = new Map<number, Set<number>>();
  for (const slot of item.time_slots) {
    const end = Math.min(slot.start_period + slot.duration, 13);
    const bucket = byDay.get(slot.weekday) ?? new Set<number>();
    for (let period = slot.start_period; period < end; period += 1) {
      bucket.add(period);
    }
    byDay.set(slot.weekday, bucket);
  }
  return byDay;
}

/** null 表示周次未解析（按全学期），与任何课程都视为重叠。 */
function weekSetsOverlap(
  first: ReadonlySet<number> | null,
  second: ReadonlySet<number> | null,
): boolean {
  if (first === null || second === null) {
    return true;
  }
  for (const week of first) {
    if (second.has(week)) {
      return true;
    }
  }
  return false;
}

function detectConflicts(items: readonly PlanItem[]): PlanConflict[] {
  const conflicts: PlanConflict[] = [];
  const weekSets = items.map((item) =>
    item.weeks.length > 0 ? new Set(item.weeks) : null,
  );
  const slotsCache = items.map((item) => periodsByDay(item));

  for (let first = 0; first < items.length; first += 1) {
    for (let second = first + 1; second < items.length; second += 1) {
      if (!weekSetsOverlap(weekSets[first], weekSets[second])) {
        continue;
      }
      const firstSlots = slotsCache[first];
      const secondSlots = slotsCache[second];
      const sharedDays = [...firstSlots.keys()]
        .filter((weekday) => secondSlots.has(weekday))
        .sort((a, b) => a - b);
      for (const weekday of sharedDays) {
        const overlap = [...firstSlots.get(weekday)!]
          .filter((period) => secondSlots.get(weekday)!.has(period))
          .sort((a, b) => a - b);
        if (overlap.length > 0) {
          conflicts.push({
            course_a: itemIdent(items[first]),
            course_b: itemIdent(items[second]),
            weekday,
            overlap_periods: overlap,
          });
        }
      }
    }
  }
  return conflicts;
}

/** 节次区间可读标签：单节为「第 3 节」，多节为「第 3-4 节」。 */
function periodLabel(start: number, end: number): string {
  if (start === end) {
    return `第 ${start} 节`;
  }
  return `第 ${start}-${end} 节`;
}

interface TransferSegment {
  start: number;
  end: number;
  campus: string;
  ident: string;
  weeks: Set<number> | null;
}

/**
 * 跨校区换课用时不足的确定性提示。
 *
 * 按星期收集课程时间段并按开始节次排序；对相邻且周次重叠、校区不同且
 * 校区均非空的课程，用设置中的作息计算前一段结束到后一段开始的分钟间隔。
 * 间隔小于 `campus_transfer_minutes` 时追加可读 notes。时间段重叠的课程
 * 由 `conflicts` 单独报告，这里只检查不重叠的相邻课程。
 */
function campusTransferNotes(
  items: readonly PlanItem[],
  planSettings: PlanSettings,
  times: ReadonlyMap<number, [number, number]>,
): string[] {
  const transferMinutes = planSettings.campus_transfer_minutes;
  const notes: string[] = [];

  for (let weekday = 1; weekday <= 7; weekday += 1) {
    const segments: TransferSegment[] = [];
    for (const item of items) {
      const weekSet = item.weeks.length > 0 ? new Set(item.weeks) : null;
      for (const slot of item.time_slots) {
        if (slot.weekday !== weekday) {
          continue;
        }
        const endPeriod = Math.min(slot.start_period + slot.duration - 1, 12);
        segments.push({
          start: slot.start_period,
          end: endPeriod,
          campus: (item.campus ?? "").trim(),
          ident: itemIdent(item),
          weeks: weekSet,
        });
      }
    }
    segments.sort((a, b) => (a.start - b.start) || (a.end - b.end));

    for (let index = 0; index + 1 < segments.length; index += 1) {
      const prev = segments[index];
      const current = segments[index + 1];
      if (!prev.campus || !current.campus) {
        continue;
      }
      if (prev.campus === current.campus) {
        continue;
      }
      if (!weekSetsOverlap(prev.weeks, current.weeks)) {
        continue;
      }
      if (current.start <= prev.end) {
        // 节次重叠属于时间冲突，由 conflicts 报告。
        continue;
      }
      const prevTime = times.get(prev.end);
      const nextTime = times.get(current.start);
      if (prevTime === undefined || nextTime === undefined) {
        continue;
      }
      const gap = nextTime[0] - prevTime[1];
      if (gap >= transferMinutes) {
        continue;
      }
      notes.push(
        `${WEEKDAY_NAMES[weekday]} ${periodLabel(prev.start, prev.end)}` +
          `（${prev.ident}，${prev.campus}）与 ` +
          `${periodLabel(current.start, current.end)}` +
          `（${current.ident}，${current.campus}）换校区用时不足：` +
          `实际间隔 ${gap} 分钟，至少需要 ${transferMinutes} 分钟`,
      );
    }
  }
  return notes;
}

/** 记录周次解析失败、缺少时间/课程名的课程项。 */
function buildNotes(items: readonly PlanItem[]): string[] {
  const notes: string[] = [];
  if (items.length === 0) {
    notes.push("计划为空，未包含任何课程");
  }

  for (const item of items) {
    const ident = itemIdent(item);
    if (item.weeks.length === 0) {
      const desc = item.week_desc.trim() || "空";
      notes.push(`课程 ${ident} 周次未解析（${desc}），已按全学期计入`);
    }
    if (item.time_slots.length === 0) {
      notes.push(`课程 ${ident} 缺少上课时间，未纳入课表模拟`);
    }
    if (!item.name) {
      notes.push(`课程 ${ident} 缺少课程名信息（快照可能缺失）`);
    }
  }
  return notes;
}

// ── 入口 ─────────────────────────────────────────────────────

function validateIterations(iterations: unknown): number {
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < MIN_ITERATIONS ||
    iterations > MAX_ITERATIONS
  ) {
    throw new Error(
      `迭代次数必须在 ${MIN_ITERATIONS}-${MAX_ITERATIONS} 之间`,
    );
  }
  return iterations;
}

/**
 * 分析一张模拟课表。
 *
 * @throws 迭代次数越界或非整数时抛出错误。
 */
export async function analyzePlan(
  plan: Plan,
  planSettings: PlanSettings,
  iterations: number,
  options: AnalyzeOptions = {},
): Promise<PlanAnalysis> {
  const iterationCount = validateIterations(iterations);

  const items = [...plan.items];
  applyEligibility(items, planSettings);
  const weights = planSettings.stress_weights;
  const times = periodMinutes(effectivePeriods(planSettings));
  const probabilities = items.map((item) => selectionProbability(item));
  const probabilityByIdent = new Map<string, number>();
  items.forEach((item, index) => {
    probabilityByIdent.set(itemIdent(item), probabilities[index]);
  });

  const accumulator = await simulate(
    items,
    probabilities,
    iterationCount,
    times,
    weights,
    planSettings.sleep_wash_minutes,
    true,
    options,
  );
  const days = buildDays(
    accumulator,
    iterationCount,
    planSettings.nap_sufficient_minutes,
  );

  const weeks = await buildWeeks(
    items,
    probabilities,
    iterationCount,
    times,
    weights,
    planSettings.sleep_wash_minutes,
    maxWeek(items),
    options,
  );

  const eligibility: PlanItemEligibility[] = buildEligibility(
    items,
    planSettings,
    probabilityByIdent,
  );

  return {
    plan_id: plan.id,
    generated_at: nowIso(),
    iterations: iterationCount,
    days,
    weeks,
    conflicts: detectConflicts(items),
    items: eligibility,
    notes: [...buildNotes(items), ...campusTransferNotes(items, planSettings, times)],
  };
}
