import { describe, expect, it } from "vitest";

import { settings } from "../src/config.js";
import { planItemSchema } from "../src/models/schemas.js";
import { maxWeek, parseWeeks } from "../src/plans/weeks.js";

function item(weeks?: number[], code = "A") {
  return planItemSchema.parse({ course_code: code, weeks });
}

describe("parseWeeks", () => {
  it("简单区间", () => {
    expect(parseWeeks("1-16周")).toEqual([
      Array.from({ length: 16 }, (_, index) => index + 1),
      true,
    ]);
  });

  it("逗号区间", () => {
    const [weeks, ok] = parseWeeks("1-8,10-16周");
    expect(ok).toBe(true);
    expect(weeks).toEqual([
      ...Array.from({ length: 8 }, (_, index) => index + 1),
      ...Array.from({ length: 7 }, (_, index) => index + 10),
    ]);
  });

  it("前导「第」", () => {
    expect(parseWeeks("第1-16周")).toEqual([
      Array.from({ length: 16 }, (_, index) => index + 1),
      true,
    ]);
  });

  it("单点与区间混合", () => {
    expect(parseWeeks("1,3,5-9周")).toEqual([[1, 3, 5, 6, 7, 8, 9], true]);
  });

  it("全角数字与标点", () => {
    expect(parseWeeks("１，３，５－９周")).toEqual([
      [1, 3, 5, 6, 7, 8, 9],
      true,
    ]);
  });

  it("单周", () => {
    expect(parseWeeks("1-9单周")).toEqual([[1, 3, 5, 7, 9], true]);
  });

  it("双周", () => {
    expect(parseWeeks("2-16双周")).toEqual([
      [2, 4, 6, 8, 10, 12, 14, 16],
      true,
    ]);
  });

  it("括号单双周", () => {
    expect(parseWeeks("1-9周(单)")).toEqual([[1, 3, 5, 7, 9], true]);
    expect(parseWeeks("2-10周（双）")).toEqual([[2, 4, 6, 8, 10], true]);
  });

  it("没有「周」字", () => {
    const [weeks, ok] = parseWeeks("1-8,10-16");
    expect(ok).toBe(true);
    expect(weeks).toEqual([
      ...Array.from({ length: 8 }, (_, index) => index + 1),
      ...Array.from({ length: 7 }, (_, index) => index + 10),
    ]);
  });

  it("空文本", () => {
    expect(parseWeeks("")).toEqual([[], false]);
    expect(parseWeeks("   ")).toEqual([[], false]);
  });

  it("无法解析的文本", () => {
    expect(parseWeeks("每周")).toEqual([[], false]);
    expect(parseWeeks("abc")).toEqual([[], false]);
  });

  it("反向区间", () => {
    expect(parseWeeks("16-1周")).toEqual([[], false]);
  });

  it("单双周冲突", () => {
    // 单/双同时出现，语义无法确定。
    expect(parseWeeks("1-16单双周")).toEqual([[], false]);
  });

  it("越界", () => {
    expect(parseWeeks("0-16周")).toEqual([[], false]);
    expect(parseWeeks("1-99周")).toEqual([[], false]);
  });
});

describe("maxWeek", () => {
  it("取课程项最大周次", () => {
    expect(maxWeek([item([1, 2, 3], "A"), item([5, 16], "B")])).toBe(16);
  });

  it("无可用周次回退默认总周数", () => {
    expect(maxWeek([item(undefined, "A"), item([], "B")])).toBe(
      settings.defaultTotalWeeks,
    );
  });

  it("支持普通对象形态", () => {
    expect(maxWeek([{ weeks: [1, 7] }])).toBe(7);
  });
});
