import { describe, expect, it } from "vitest";

import {
  optimizeConstraintsSchema,
  planItemSchema,
  timeSlotSchema,
  type OptimizeConstraints,
  type PlanItem,
  type TimeSlot,
} from "../src/models/schemas.js";
import { findConflicts, optimize } from "../src/plans/optimizer.js";

function slot(weekday: number, start: number, duration: number): TimeSlot {
  return timeSlotSchema.parse({
    weekday,
    start_period: start,
    duration,
  });
}

interface ItemOverrides {
  credit?: number;
  weeks?: number[];
  name?: string;
  category?: string;
  category2?: string;
  capacity?: number;
  remaining?: number;
}

function makeItem(
  code: string,
  slots: TimeSlot[],
  overrides: ItemOverrides = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: overrides.name ?? code,
    time_slots: slots,
    weeks: overrides.weeks ?? [],
    credit: overrides.credit ?? 1.0,
    course_category: overrides.category ?? "",
    course_category2: overrides.category2 ?? "",
    capacity: overrides.capacity ?? 0,
    remaining: overrides.remaining ?? 0,
    source: "catalog",
  });
}

function ids(items: readonly PlanItem[]): string[] {
  return items.map((item) => `${item.course_code}/${item.seq_code}`);
}

function constraints(value: Record<string, unknown>): OptimizeConstraints {
  return optimizeConstraintsSchema.parse(value);
}

describe("硬约束", () => {
  it("禁用时段会剪枝", () => {
    const morning = makeItem("A", [slot(1, 1, 2)]);
    const afternoon = makeItem("B", [slot(1, 5, 2)]);
    const result = optimize(
      [morning, afternoon],
      constraints({ forbidden_periods: { "1": [1, 2] } }),
    );
    expect(ids(result.selected)).toEqual(["B/01"]);
    expect(result.feasible).toBe(true);
    expect(result.notes.some((note) => note.includes("剪枝"))).toBe(true);
  });

  it("max_early=0 排除早课", () => {
    const early = makeItem("A", [slot(1, 1, 1)]);
    const afternoon = makeItem("B", [slot(1, 5, 1)]);
    const result = optimize(
      [early, afternoon],
      constraints({ max_early: 0 }),
    );
    expect(ids(result.selected)).toEqual(["B/01"]);
  });

  it("max_late=0 排除晚课", () => {
    const evening = makeItem("A", [slot(1, 9, 2)]);
    const afternoon = makeItem("B", [slot(1, 5, 2)]);
    const result = optimize(
      [evening, afternoon],
      constraints({ max_late: 0 }),
    );
    expect(ids(result.selected)).toEqual(["B/01"]);
  });

  it("max_credit 限制选课数量", () => {
    const first = makeItem("A", [slot(1, 1, 1)], {
      credit: 3.0,
      category: "通识",
    });
    const second = makeItem("B", [slot(1, 5, 1)], { credit: 3.0 });
    const result = optimize(
      [first, second],
      constraints({ max_credit: 3.0, preferred_categories: ["通识"] }),
    );
    expect(ids(result.selected)).toEqual(["A/01"]);
    expect(result.metrics.total_credit).toBeCloseTo(3.0, 6);
  });

  it("时间冲突保留得分更高者", () => {
    const preferred = makeItem("A", [slot(1, 1, 2)], {
      category: "通识",
    });
    const overlapping = makeItem("B", [slot(1, 2, 2)]);
    const result = optimize(
      [preferred, overlapping],
      constraints({ preferred_categories: ["通识"] }),
    );
    expect(ids(result.selected)).toEqual(["A/01"]);
    expect(findConflicts([preferred, overlapping])).toHaveLength(1);
  });

  it("同一课程号只取一个课序号", () => {
    const first = makeItem("A", [slot(1, 1, 1)]);
    const second = planItemSchema.parse({
      ...first,
      seq_code: "02",
      time_slots: [slot(2, 1, 1)],
    });
    const result = optimize([first, second], constraints({}));
    expect(result.selected).toHaveLength(1);
  });
});

describe("可行性", () => {
  it("学分不足时报告不可行", () => {
    const item = makeItem("A", [slot(1, 1, 1)], { credit: 1.0 });
    const result = optimize([item], constraints({ min_credit: 5.0 }));
    expect(result.feasible).toBe(false);
    expect(result.notes.some((note) => note.includes("低于下限"))).toBe(true);
  });

  it("学分满足下限可行", () => {
    const item = makeItem("A", [slot(1, 1, 1)], { credit: 3.0 });
    const result = optimize([item], constraints({ min_credit: 3.0 }));
    expect(result.feasible).toBe(true);
  });

  it("下限大于上限不可行", () => {
    const item = makeItem("A", [slot(1, 1, 1)]);
    const result = optimize(
      [item],
      constraints({ min_credit: 4.0, max_credit: 2.0 }),
    );
    expect(result.feasible).toBe(false);
    expect(result.selected).toEqual([]);
  });

  it("空候选", () => {
    const result = optimize([], constraints({}));
    expect(result.feasible).toBe(true);
    expect(result.selected).toEqual([]);
    expect(result.notes).toContain("没有候选课程");
  });
});

describe("打分", () => {
  it("关键词偏好排序更高", () => {
    const interesting = makeItem("A", [slot(1, 1, 1)], {
      name: "人工智能导论",
    });
    const plain = makeItem("B", [slot(2, 1, 1)], { name: "大学物理" });
    const result = optimize(
      [plain, interesting],
      constraints({
        preferred_keywords: ["人工智能"],
        max_credit: 1.0,
      }),
    );
    expect(ids(result.selected)).toEqual(["A/01"]);
    expect(result.score).toBeGreaterThan(0);
  });

  it("热度代理排序更高", () => {
    // 需求占比更高（剩余更少）的课程得分更高。
    const popular = makeItem("A", [slot(1, 1, 1)], {
      capacity: 100,
      remaining: 10,
    });
    const quiet = makeItem("B", [slot(2, 1, 1)], {
      capacity: 100,
      remaining: 90,
    });
    const result = optimize(
      [quiet, popular],
      constraints({ max_credit: 1.0 }),
    );
    expect(ids(result.selected)).toEqual(["A/01"]);
  });

  it("输出确定", () => {
    const candidates = [
      makeItem("B", [slot(2, 1, 1)], { category: "通识" }),
      makeItem("A", [slot(1, 5, 1)]),
    ];
    const value = constraints({ preferred_categories: ["通识"] });
    const first = optimize(candidates, value);
    const second = optimize(candidates, value);
    expect(ids(first.selected)).toEqual(ids(second.selected));
    expect(first.score).toBe(second.score);
    const { metrics: _firstMetrics, ...firstRest } = first;
    const { metrics: _secondMetrics, ...secondRest } = second;
    expect(firstRest).toEqual(secondRest);
  });

  it("notes 始终说明非最优", () => {
    const result = optimize([], constraints({}));
    expect(
      result.notes.some((note) => note.includes("不保证全局最优")),
    ).toBe(true);
  });
});
