import { describe, expect, it } from "vitest";

import { settings } from "../src/config.js";
import {
  planItemSchema,
  planSchema,
  planSettingsSchema,
  stressWeightsSchema,
  timeSlotSchema,
  type Plan,
  type PlanItem,
  type PlanSeries,
  type PlanSettings,
  type TimeSlot,
} from "../src/models/schemas.js";
import { analyzePlan, computeStress } from "../src/plans/analysis.js";
import { buildPlanSeries } from "../src/plans/series.js";

const FIXED_TS = "2026-01-01T00:00:00+00:00";

function makeSettings(overrides: Record<string, unknown> = {}): PlanSettings {
  return planSettingsSchema.parse({
    periods: settings.defaultPeriodTimes.map((period) => ({ ...period })),
    stress_weights: stressWeightsSchema.parse({}),
    ...overrides,
  });
}

function slot(weekday: number, startPeriod: number, duration: number): TimeSlot {
  return timeSlotSchema.parse({
    weekday,
    start_period: startPeriod,
    duration,
  });
}

function makeItem(
  code: string,
  slots: TimeSlot[],
  options: {
    weeks?: number[];
    week_desc?: string;
    source?: "catalog" | "schedule" | "manual";
    capacity?: number;
    remaining?: number;
    enrolled?: number;
    campus?: string;
  } = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: code,
    time_slots: slots,
    weeks: options.weeks ?? [],
    week_desc: options.week_desc ?? "",
    source: options.source ?? "catalog",
    capacity: options.capacity ?? 0,
    remaining: options.remaining ?? 0,
    enrolled: options.enrolled ?? 0,
    campus: options.campus ?? "",
  });
}

function makePlan(items: PlanItem[], planId = "plan-series"): Plan {
  return planSchema.parse({
    id: planId,
    name: "序列计划",
    items,
    created_at: FIXED_TS,
    updated_at: FIXED_TS,
  });
}

function findSeries(
  result: { series: PlanSeries[] },
  day: PlanSeries["day"],
  period: PlanSeries["period"],
  metric: PlanSeries["metric"],
): PlanSeries {
  const found = result.series.find(
    (item) =>
      item.day === day && item.period === period && item.metric === metric,
  );
  if (!found) {
    throw new Error(`未找到序列 ${day}/${period}/${metric}`);
  }
  return found;
}

function oneDayPeriods(start: number, duration: number, weekday = 1): TimeSlot {
  return slot(weekday, start, duration);
}

describe("day × period × metric", () => {
  it("单日指标", () => {
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["1"],
      ["all"],
      ["periods", "stress", "full_probability"],
    );
    expect(result.weeks).toEqual([1, 2]);
    expect(findSeries(result, "1", "all", "periods").values).toEqual([
      2.0, 2.0,
    ]);
    // 2 节 + 早课 1 + 连续段 0.5 = 3.5（与分析引擎一致）。
    expect(findSeries(result, "1", "all", "stress").values).toEqual([
      3.5, 3.5,
    ]);
    // 只有 1-2 节有课，1-8 节未全占。
    expect(
      findSeries(result, "1", "all", "full_probability").values,
    ).toEqual([0.0, 0.0]);
  });

  it("时段窗口", () => {
    const course = makeItem("A", [oneDayPeriods(9, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["1"],
      ["all", "morning", "afternoon", "evening"],
      ["periods", "stress"],
    );
    expect(findSeries(result, "1", "all", "periods").values).toEqual([2.0]);
    expect(findSeries(result, "1", "morning", "periods").values).toEqual([
      0.0,
    ]);
    expect(findSeries(result, "1", "afternoon", "periods").values).toEqual([
      0.0,
    ]);
    expect(findSeries(result, "1", "evening", "periods").values).toEqual([
      2.0,
    ]);
    expect(findSeries(result, "1", "evening", "stress").values).toEqual([
      3.5,
    ]);
    expect(findSeries(result, "1", "morning", "stress").values).toEqual([
      0.0,
    ]);
  });

  it("满课概率为乘积", () => {
    const fullDay = makeItem(
      "A",
      [oneDayPeriods(1, 4), oneDayPeriods(5, 4)],
      { weeks: [1], source: "schedule" },
    );
    const result = buildPlanSeries(
      makePlan([fullDay]),
      makeSettings(),
      ["1"],
      ["all", "morning", "afternoon", "evening"],
      ["full_probability"],
    );
    expect(
      findSeries(result, "1", "all", "full_probability").values,
    ).toEqual([1.0]);
    expect(
      findSeries(result, "1", "morning", "full_probability").values,
    ).toEqual([1.0]);
    expect(
      findSeries(result, "1", "afternoon", "full_probability").values,
    ).toEqual([1.0]);
    expect(
      findSeries(result, "1", "evening", "full_probability").values,
    ).toEqual([0.0]);
  });

  it("day=all 为各天平均值", () => {
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["all", "1", "2"],
      ["all"],
      ["periods", "stress"],
    );
    const dayOne = findSeries(result, "1", "all", "periods").values[0];
    const dayTwo = findSeries(result, "2", "all", "periods").values[0];
    const dayAll = findSeries(result, "all", "all", "periods").values[0];
    expect(dayTwo).toBe(0.0);
    expect(dayAll).toBeCloseTo((dayOne + dayTwo) / 7, 4);
    expect(dayAll).toBeCloseTo(2 / 7, 4);
  });
});

describe("周次", () => {
  it("按周过滤", () => {
    const monday = makeItem("A", [oneDayPeriods(1, 2, 1)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const tuesday = makeItem("B", [oneDayPeriods(1, 2, 2)], {
      weeks: [2, 3],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([monday, tuesday]),
      makeSettings(),
      ["all", "1", "2"],
      ["all"],
      ["periods"],
    );
    expect(result.weeks).toEqual([1, 2, 3]);
    expect(findSeries(result, "1", "all", "periods").values).toEqual([
      2.0, 2.0, 0.0,
    ]);
    expect(findSeries(result, "2", "all", "periods").values).toEqual([
      0.0, 2.0, 2.0,
    ]);
    expect(findSeries(result, "all", "all", "periods").values).toEqual([
      Math.round((2 / 7) * 10000) / 10000,
      Math.round((4 / 7) * 10000) / 10000,
      Math.round((2 / 7) * 10000) / 10000,
    ]);
  });

  it("未解析周次计入所有周", () => {
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [],
      week_desc: "外星周次",
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["1"],
      ["all"],
      ["periods"],
    );
    const expectedWeeks = Array.from(
      { length: settings.defaultTotalWeeks },
      (_, index) => index + 1,
    );
    expect(result.weeks).toEqual(expectedWeeks);
    expect(findSeries(result, "1", "all", "periods").values).toEqual(
      expectedWeeks.map(() => 2.0),
    );
  });
});

describe("空与默认", () => {
  it("空计划全为 0", () => {
    const result = buildPlanSeries(makePlan([]), makeSettings());
    expect(result.weeks).toEqual(
      Array.from({ length: settings.defaultTotalWeeks }, (_, index) => index + 1),
    );
    // 缺省返回全部 8×4×3 组合。
    expect(result.series).toHaveLength(8 * 4 * 3);
    for (const series of result.series) {
      expect(series.values).toHaveLength(result.weeks.length);
      expect(series.values.every((value) => value === 0.0)).toBe(true);
    }
  });

  it("空作息设置也可计算", () => {
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      planSettingsSchema.parse({ periods: [] }),
      ["1"],
      ["all"],
      ["periods", "stress"],
    );
    expect(findSeries(result, "1", "all", "periods").values).toEqual([2.0]);
    expect(findSeries(result, "1", "all", "stress").values).toEqual([3.5]);
  });

  it("默认序列顺序", () => {
    const result = buildPlanSeries(makePlan([]), makeSettings());
    const first = result.series[0];
    expect([first.day, first.period, first.metric]).toEqual([
      "all",
      "all",
      "stress",
    ]);
  });

  it("非法维度抛错", () => {
    expect(() =>
      buildPlanSeries(
        makePlan([]),
        makeSettings(),
        undefined,
        undefined,
        ["bogus"] as unknown as never[],
      ),
    ).toThrow();
    expect(() =>
      buildPlanSeries(
        makePlan([]),
        makeSettings(),
        ["8"] as unknown as never[],
      ),
    ).toThrow();
  });
});

describe("压力一致性", () => {
  it("与分析引擎公式一致", () => {
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["1"],
      ["all"],
      ["stress"],
    );
    const expected = computeStress(
      new Map([
        [1, ""],
        [2, ""],
      ]),
      stressWeightsSchema.parse({}),
    )[1];
    expect(findSeries(result, "1", "all", "stress").values).toEqual([
      expected,
    ]);
  });

  it("day=all 与分析周次折线逐点对齐", async () => {
    const buildItems = () => [
      makeItem("A", [oneDayPeriods(1, 2, 1)], {
        weeks: [1, 2],
        source: "schedule",
      }),
      makeItem("B", [oneDayPeriods(9, 2, 3)], {
        weeks: [2, 3],
        source: "schedule",
      }),
    ];

    const settingsObj = makeSettings();
    const analysis = await analyzePlan(
      makePlan(buildItems()),
      settingsObj,
      10,
    );
    const result = buildPlanSeries(
      makePlan(buildItems()),
      settingsObj,
      ["all"],
      ["all"],
      ["periods", "stress"],
    );
    expect(findSeries(result, "all", "all", "periods").values).toEqual(
      analysis.weeks.map((point) => point.expected_periods),
    );
    expect(findSeries(result, "all", "all", "stress").values).toEqual(
      analysis.weeks.map((point) => point.daily_avg_stress),
    );
  });

  it("跨校区惩罚", () => {
    const first = makeItem("A", [oneDayPeriods(1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [oneDayPeriods(2, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "西区",
    });
    const result = buildPlanSeries(
      makePlan([first, second]),
      makeSettings(),
      ["1"],
      ["all"],
      ["stress"],
    );
    const expected = computeStress(
      new Map([
        [1, "东区"],
        [2, "西区"],
      ]),
      stressWeightsSchema.parse({}),
    )[1];
    expect(findSeries(result, "1", "all", "stress").values).toEqual([
      expected,
    ]);
  });

  it("不确定课程的期望值", () => {
    // enrolled=1, remaining=1 → p=1/(1+1)=0.5，2 节连上（任务 016 起概率取余量 ÷（已选人数 + 1））。
    const course = makeItem("A", [oneDayPeriods(1, 2)], {
      weeks: [1],
      capacity: 2,
      remaining: 1,
      enrolled: 1,
    });
    const result = buildPlanSeries(
      makePlan([course]),
      makeSettings(),
      ["1"],
      ["all"],
      ["periods", "stress"],
    );
    // 期望节次 = 0.5 + 0.5 = 1.0。
    expect(findSeries(result, "1", "all", "periods").values).toEqual([1.0]);
    // 期望压力 = 1（节次）+ 0.5（早课）+ 0.25（连续 0.5×0.5）= 1.75。
    expect(findSeries(result, "1", "all", "stress").values).toEqual([1.75]);
  });
});

describe("确定性与有限性", () => {
  function plan(): Plan {
    return makePlan([
      makeItem("A", [oneDayPeriods(1, 2)], {
        weeks: [1, 2],
        source: "schedule",
        campus: "东区",
      }),
      makeItem("B", [oneDayPeriods(9, 2, 3)], {
        weeks: [2, 3],
        capacity: 5,
        remaining: 2,
        campus: "西区",
      }),
    ]);
  }

  it("重复调用结果一致", () => {
    const settingsObj = makeSettings();
    const first = buildPlanSeries(plan(), settingsObj);
    const second = buildPlanSeries(plan(), settingsObj);
    expect(first).toEqual(second);
  });

  it("数值有限", () => {
    const result = buildPlanSeries(plan(), makeSettings());
    for (const series of result.series) {
      for (const value of series.values) {
        expect(Number.isFinite(value)).toBe(true);
        expect(Number.isNaN(value)).toBe(false);
      }
    }
  });
});
