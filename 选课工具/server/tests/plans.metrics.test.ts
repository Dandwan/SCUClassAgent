import { describe, expect, it } from "vitest";

import {
  planItemSchema,
  timeSlotSchema,
  type PlanItem,
} from "../src/models/schemas.js";
import { computeMetrics } from "../src/plans/metrics.js";

function slot(weekday: number, startPeriod: number, duration: number) {
  return timeSlotSchema.parse({
    weekday,
    start_period: startPeriod,
    duration,
  });
}

function makeItem(
  code: string,
  slots: PlanItem["time_slots"],
  options: { weeks?: number[]; credit?: number; name?: string } = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: options.name ?? code,
    time_slots: slots,
    weeks: options.weeks ?? [],
    credit: options.credit ?? 0,
  });
}

describe("空计划", () => {
  it("所有天都空闲", () => {
    const metrics = computeMetrics([]);
    expect(metrics.days).toHaveLength(7);
    expect(metrics.free_weekdays).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(metrics.evening_free_weekdays).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(metrics.total_early).toBe(0);
    expect(metrics.total_late).toBe(0);
    expect(metrics.total_credit).toBe(0.0);
    for (const day of metrics.days) {
      expect(day.occupied_periods).toEqual([]);
      expect(day.earliest_period).toBeNull();
      expect(day.latest_period).toBeNull();
      expect(day.evening_free).toBe(true);
      expect(day.free_day).toBe(true);
    }
  });
});

describe("早课与晚课", () => {
  it("统计早课节次", () => {
    const course = makeItem("A", [slot(1, 1, 2)]);
    const day = computeMetrics([course]).days[0];
    expect(day.occupied_periods).toEqual([1, 2]);
    expect(day.early_count).toBe(2);
    expect(day.late_count).toBe(0);
    expect(day.earliest_period).toBe(1);
    expect(day.latest_period).toBe(2);
    expect(day.evening_free).toBe(true);
    expect(day.free_day).toBe(false);

    const metrics = computeMetrics([course]);
    expect(metrics.total_early).toBe(2);
    expect(metrics.free_weekdays).not.toContain(1);
    expect(metrics.evening_free_weekdays).toContain(1);
  });

  it("统计晚课节次", () => {
    const course = makeItem("A", [slot(2, 9, 4)]);
    const metrics = computeMetrics([course]);
    const day = metrics.days[1];
    expect(day.occupied_periods).toEqual([9, 10, 11, 12]);
    expect(day.late_count).toBe(4);
    expect(day.early_count).toBe(0);
    expect(day.evening_free).toBe(false);
    expect(metrics.evening_free_weekdays).not.toContain(2);
    expect(metrics.total_late).toBe(4);
  });

  it("混合日的边界", () => {
    const course = makeItem("A", [slot(3, 1, 1), slot(3, 5, 1), slot(3, 9, 1)]);
    const day = computeMetrics([course]).days[2];
    expect(day.occupied_periods).toEqual([1, 5, 9]);
    expect(day.earliest_period).toBe(1);
    expect(day.latest_period).toBe(9);
    expect(day.early_count).toBe(1);
    expect(day.late_count).toBe(1);
    expect(day.evening_free).toBe(false);
  });
});

describe("周次过滤", () => {
  it("按周次选择生效课程", () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1, 2],
      credit: 3.0,
    });
    const weekOne = computeMetrics([course], 1);
    expect(weekOne.days[0].occupied_periods).toEqual([1, 2]);
    expect(weekOne.total_credit).toBe(3.0);

    const weekThree = computeMetrics([course], 3);
    expect(weekThree.days[0].occupied_periods).toEqual([]);
    expect(weekThree.total_credit).toBe(0.0);
  });

  it("未解析周次计入所有周", () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [],
      credit: 2.0,
    });
    for (const week of [1, 5, 16]) {
      const metrics = computeMetrics([course], week);
      expect(metrics.days[0].occupied_periods).toEqual([1, 2]);
      expect(metrics.total_credit).toBe(2.0);
    }
  });
});

describe("汇总", () => {
  it("总学分与多门课程", () => {
    const first = makeItem("A", [slot(1, 1, 2)], { credit: 3.0 });
    const second = makeItem("B", [slot(4, 5, 2)], { credit: 1.5 });
    const metrics = computeMetrics([first, second]);
    expect(metrics.total_credit).toBe(4.5);
    expect(metrics.total_early).toBe(2);
    expect(metrics.free_weekdays).toEqual([2, 3, 5, 6, 7]);
  });

  it("重叠时段不重复计节次", () => {
    const first = makeItem("A", [slot(1, 1, 2)]);
    const second = makeItem("B", [slot(1, 2, 2)]);
    const day = computeMetrics([first, second]).days[0];
    expect(day.occupied_periods).toEqual([1, 2, 3]);
    expect(day.early_count).toBe(2);
  });
});
