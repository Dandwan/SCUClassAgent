/**
 * 周次解析（移植自 `backend/plans/weeks.py`）。
 *
 * 教务的 `week_desc` 是自由文本，本模块只做确定性解析：
 * 解析成功返回 `[升序周次列表, true]`，任何无法确定的情况都返回 `[[], false]`，
 * 绝不猜测或静默按全学期计算。
 */

import { settings } from "../config.js";

// 全角数字/标点 → 半角（与 Python `str.maketrans` 表一致）。
const TRANSLATION: Readonly<Record<string, string>> = Object.freeze({
  "０": "0",
  "１": "1",
  "２": "2",
  "３": "3",
  "４": "4",
  "５": "5",
  "６": "6",
  "７": "7",
  "８": "8",
  "９": "9",
  "，": ",",
  "、": ",",
  "；": ",",
  ";": ",",
  "－": "-",
  "—": "-",
  "–": "-",
  "～": "-",
  "~": "-",
  "（": "(",
  "）": ")",
});

// 单个周次或 a-b 范围。
const WEEK_TOKEN = /\d+(?:\s*-\s*\d+)?/g;

// 合理周次上界：超出的数字视为无法确定，宁可解析失败。
const MAX_WEEK = 60;

function normalize(weekDesc: string): string {
  let result = "";
  for (const char of weekDesc) {
    result += TRANSLATION[char] ?? char;
  }
  return result;
}

/**
 * 解析周次描述。
 *
 * @param weekDesc 教务周次文本，如 "1-16周"、"1-8,10-16周"、"2-16双周"。
 * @returns `[周次升序去重列表, 是否成功解析]`。空文本、无数字、反向区间、
 * 单双周标记冲突或周次越界均返回 `[[], false]`。
 */
export function parseWeeks(weekDesc: string): [number[], boolean] {
  if (typeof weekDesc !== "string" || weekDesc.trim().length === 0) {
    return [[], false];
  }

  const text = normalize(weekDesc);

  const hasOdd = text.includes("单");
  const hasEven = text.includes("双");
  // 单/双同时出现 → 语义无法确定，不猜测。
  if (hasOdd && hasEven) {
    return [[], false];
  }

  const weeks = new Set<number>();
  let matched = false;
  for (const match of text.matchAll(WEEK_TOKEN)) {
    const token = match[0];
    matched = true;
    if (token.includes("-")) {
      const [rawStart, rawEnd] = token.split("-", 2);
      const start = Number(rawStart);
      const end = Number(rawEnd);
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        return [[], false];
      }
      if (start < 1 || end > MAX_WEEK || start > end) {
        return [[], false];
      }
      for (let week = start; week <= end; week += 1) {
        weeks.add(week);
      }
    } else {
      const week = Number(token);
      if (!Number.isInteger(week)) {
        return [[], false];
      }
      if (week < 1 || week > MAX_WEEK) {
        return [[], false];
      }
      weeks.add(week);
    }
  }

  if (!matched) {
    return [[], false];
  }

  let filtered = weeks;
  if (hasOdd) {
    filtered = new Set([...weeks].filter((week) => week % 2 === 1));
  } else if (hasEven) {
    filtered = new Set([...weeks].filter((week) => week % 2 === 0));
  }

  if (filtered.size === 0) {
    return [[], false];
  }

  return [[...filtered].sort((a, b) => a - b), true];
}

/** 兼容 PlanItem 与普通对象两种形态，取已解析周次。 */
export interface WeekBearing {
  weeks?: number[] | null;
}

function itemWeeks(item: WeekBearing): number[] {
  const raw = item.weeks ?? [];
  return raw.map((week) => Math.trunc(Number(week)));
}

/**
 * 取所有课程项已解析周次的最大值。
 * 无任何可用周次时返回 `settings.defaultTotalWeeks`。
 */
export function maxWeek(items: Iterable<WeekBearing>): number {
  let maximum: number | null = null;
  for (const item of items) {
    for (const week of itemWeeks(item)) {
      if (maximum === null || week > maximum) {
        maximum = week;
      }
    }
  }
  return maximum ?? settings.defaultTotalWeeks;
}
