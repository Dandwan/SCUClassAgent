/**
 * 选课资格启发式判定（移植自 `backend/plans/eligibility.py`，任务 007 s2 的两层判定）。
 *
 * 只依据现有可得数据给出「可选 / 不可选」与原因：
 *
 * - 硬性条件（会改变 `selectable`）：可选目录课程课余量 ≤ 0、与计划内课程时间冲突。
 * - 软提示（不改变 `selectable`）：专业限制、年级、校区、必选课程名、
 *   希望/规避词条、兴趣/不感兴趣方向、志愿式选课与限制说明原文。
 *
 * 软提示必须可解释：能由数据确定的只有「早八 = 1-2 节」「晚课 = 9-12 节」
 * 与「本校区（校区文本相等）」；其余词条只对课程名、类别、院系做包含匹配，
 * 无法判断的偏好不伪造结论。
 */

import type {
  PlanItem,
  PlanItemEligibility,
  PlanSettings,
} from "../models/schemas.js";

const LIMIT_WORDS = ["限", "仅限", "只限", "面向"] as const;
const MAJOR_CONTEXT = ["专业", "学院", "系", "方向"] as const;
const EARLY_PERIODS: ReadonlySet<number> = new Set([1, 2]);
const EVENING_PERIODS: ReadonlySet<number> = new Set([9, 10, 11, 12]);

function ident(item: PlanItem): string {
  return `${item.course_code}/${item.seq_code}`;
}

function periodSet(start: number, duration: number): Set<number> {
  const result = new Set<number>();
  for (let period = start; period < start + duration; period += 1) {
    result.add(period);
  }
  return result;
}

/** 任一方周次未解析（空）时视为「任意周」，避免漏报冲突。 */
function weeksOverlap(
  first: readonly number[],
  second: readonly number[],
): boolean {
  if (first.length === 0 || second.length === 0) {
    return true;
  }
  const firstSet = new Set(first);
  return second.some((week) => firstSet.has(week));
}

function occupiedPeriods(item: PlanItem): Set<number> {
  const periods = new Set<number>();
  for (const slot of item.time_slots) {
    for (const period of periodSet(slot.start_period, slot.duration)) {
      periods.add(period);
    }
  }
  return periods;
}

function conflictReasons(
  item: PlanItem,
  items: readonly PlanItem[],
): string[] {
  const reasons: string[] = [];
  for (const other of items) {
    if (other === item || ident(other) === ident(item)) {
      continue;
    }
    let hit = false;
    for (const slotA of item.time_slots) {
      for (const slotB of other.time_slots) {
        if (slotA.weekday !== slotB.weekday) {
          continue;
        }
        const overlap = intersection(
          periodSet(slotA.start_period, slotA.duration),
          periodSet(slotB.start_period, slotB.duration),
        );
        if (overlap.size > 0 && weeksOverlap(item.weeks, other.weeks)) {
          const periods = [...overlap].sort((a, b) => a - b).join(",");
          reasons.push(
            `与 ${other.name || ident(other)} 时间冲突（周` +
              `${slotA.weekday} 第${periods}节）`,
          );
          hit = true;
          break;
        }
      }
      if (hit) {
        break;
      }
    }
  }
  return reasons;
}

function intersection(first: Set<number>, second: Set<number>): Set<number> {
  const result = new Set<number>();
  const [small, large] = first.size <= second.size ? [first, second] : [second, first];
  for (const value of small) {
    if (large.has(value)) {
      result.add(value);
    }
  }
  return result;
}

function remainingReasons(item: PlanItem): string[] {
  // 真实课表来源的课程已在课表里，容量字段为 0，不能据此判不可选。
  if (item.source !== "catalog") {
    return [];
  }
  if (item.remaining <= 0) {
    return ["课余量为 0（已满或不可选）"];
  }
  return [];
}

/** 去空、去重并保持原顺序。 */
function unique(values: readonly string[] | null | undefined): string[] {
  const result: string[] = [];
  for (const value of values ?? []) {
    const text = String(value ?? "").trim();
    if (text.length > 0 && !result.includes(text)) {
      result.push(text);
    }
  }
  return result;
}

function majorReasons(item: PlanItem, settings: PlanSettings): string[] {
  const text = (item.restriction ?? "").trim();
  if (text.length === 0) {
    return [];
  }
  const hasLimit = LIMIT_WORDS.some((word) => text.includes(word));
  const hasMajorContext = MAJOR_CONTEXT.some((word) => text.includes(word));
  if (!(hasLimit && hasMajorContext)) {
    // 未表现出专业/学院限制语义，仅作为说明文本。
    return [`限制说明：${text}`];
  }

  const major = (settings.my_major ?? "").trim();
  if (major.length === 0) {
    return [`未设置专业，专业限制未校验：${text}`];
  }

  const department = (item.department ?? "").trim();
  if (text.includes(major) || (department.length > 0 && text.includes(department))) {
    return [];
  }
  return [`专业限制提示（软提示，不改变可选性）：${text}`];
}

const GRADE_PATTERN = /\d{2,4}\s*级|年级/;

function gradeReasons(item: PlanItem, settings: PlanSettings): string[] {
  const text = (item.restriction ?? "").trim();
  if (text.length === 0 || !GRADE_PATTERN.test(text)) {
    return [];
  }
  const grade = (settings.my_grade ?? "").trim();
  if (grade.length === 0) {
    return [`未设置年级，年级限制未校验：${text}`];
  }
  if (text.includes(grade)) {
    return [];
  }
  return [`年级限制提示：${text}`];
}

function campusReasons(item: PlanItem, settings: PlanSettings): string[] {
  const courseCampus = (item.campus ?? "").trim();
  const userCampus = (settings.campus ?? "").trim();
  if (courseCampus.length === 0 || userCampus.length === 0) {
    return [];
  }
  if (courseCampus !== userCampus) {
    return [
      `校区提示：课程在 ${courseCampus}，你的校区为 ${userCampus}` +
        "（软提示，不改变可选性）",
    ];
  }
  if (unique(settings.preferred_tags).includes("本校区")) {
    return [`符合希望：本校区（${courseCampus}）`];
  }
  return [];
}

/** 词条只匹配课程名、类别与院系，避免对未知属性伪造结论。 */
function courseText(item: PlanItem): string {
  return [item.name, item.course_category, item.course_category2, item.department]
    .filter((text) => text)
    .join(" ");
}

function tagMatches(
  tag: string,
  text: string,
  periods: ReadonlySet<number>,
): boolean {
  if (tag === "早八") {
    return hasAny(periods, EARLY_PERIODS);
  }
  if (tag === "晚课") {
    return hasAny(periods, EVENING_PERIODS);
  }
  if (tag === "本校区") {
    // 由 `campusReasons` 统一处理，避免重复。
    return false;
  }
  return text.includes(tag);
}

function hasAny(
  values: ReadonlySet<number>,
  target: ReadonlySet<number>,
): boolean {
  for (const value of target) {
    if (values.has(value)) {
      return true;
    }
  }
  return false;
}

function tagReasons(item: PlanItem, settings: PlanSettings): string[] {
  const text = courseText(item);
  const periods = occupiedPeriods(item);
  const reasons: string[] = [];
  for (const tag of unique(settings.preferred_tags)) {
    if (tagMatches(tag, text, periods)) {
      reasons.push(`符合希望：${tag}`);
    }
  }
  for (const tag of unique(settings.avoid_tags)) {
    if (tagMatches(tag, text, periods)) {
      reasons.push(`命中规避偏好：${tag}`);
    }
  }
  return reasons;
}

function requiredCourseReasons(
  item: PlanItem,
  settings: PlanSettings,
): string[] {
  const text = courseText(item);
  return unique(settings.required_courses)
    .filter((name) => text.includes(name))
    .map((name) => `命中必选课程：${name}`);
}

function directionReasons(item: PlanItem, settings: PlanSettings): string[] {
  const text = courseText(item);
  const reasons: string[] = [];
  for (const direction of unique(settings.interest_directions)) {
    if (text.includes(direction)) {
      reasons.push(`命中兴趣方向：${direction}`);
    }
  }
  for (const direction of unique(settings.disinterest_directions)) {
    if (text.includes(direction)) {
      reasons.push(`命中不感兴趣方向：${direction}`);
    }
  }
  return reasons;
}

/**
 * 返回 `[是否可选, 原因列表]`。
 *
 * 只有课余量与计划内时间冲突会把 `selectable` 置为 false；
 * 其余条件均作为可解释的软提示，保持顺序稳定并去重。
 */
export function evaluateItem(
  item: PlanItem,
  items: readonly PlanItem[],
  settings: PlanSettings,
): [boolean, string[]] {
  let selectable = true;
  const reasons: string[] = [];

  // ── 硬性事实（改变可选性）──────────────────────────────
  const remaining = remainingReasons(item);
  if (remaining.length > 0) {
    selectable = false;
    reasons.push(...remaining);
  }

  const conflicts = conflictReasons(item, items);
  if (conflicts.length > 0) {
    selectable = false;
    reasons.push(...conflicts);
  }

  // ── 软提示（不改变可选性，顺序固定）────────────────────
  reasons.push(...majorReasons(item, settings));
  reasons.push(...gradeReasons(item, settings));
  reasons.push(...campusReasons(item, settings));
  reasons.push(...requiredCourseReasons(item, settings));
  reasons.push(...tagReasons(item, settings));
  reasons.push(...directionReasons(item, settings));

  if (item.selection_mode === "志愿式") {
    reasons.push("志愿式选课：需抽签/志愿录取");
  }

  // 去重但保持顺序。
  const deduped: string[] = [];
  for (const reason of reasons) {
    if (!deduped.includes(reason)) {
      deduped.push(reason);
    }
  }
  return [selectable, deduped];
}

/**
 * 就地为每个 item 写入 `selectable` / `select_reasons`，返回同一批 item。
 */
export function applyEligibility(
  items: readonly PlanItem[],
  settings: PlanSettings,
): PlanItem[] {
  for (const item of items) {
    const [selectable, reasons] = evaluateItem(item, items, settings);
    item.selectable = selectable;
    item.select_reasons = reasons;
  }
  return [...items];
}

/** 为分析结果构造逐门资格条目。 */
export function buildEligibility(
  items: readonly PlanItem[],
  settings: PlanSettings,
  probabilities: ReadonlyMap<string, number>,
): PlanItemEligibility[] {
  const lookup = (key: string): number => probabilities.get(key) ?? 0;
  return items.map((item) => {
    const [selectable, reasons] = evaluateItem(item, items, settings);
    return {
      course_code: item.course_code,
      seq_code: item.seq_code,
      name: item.name,
      selectable,
      forced: item.forced,
      reasons,
      probability: lookup(ident(item)),
    };
  });
}
