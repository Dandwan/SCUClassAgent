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
  type PlanSettings,
  type StressWeights,
  type TimeSlot,
} from "../src/models/schemas.js";
import {
  analyzePlan,
  selectionProbability,
} from "../src/plans/analysis.js";

const FIXED_TS = "2026-01-01T00:00:00+00:00";

function periodTimes() {
  return settings.defaultPeriodTimes.map((period) => ({ ...period }));
}

function makeSettings(options: {
  stress_weights?: StressWeights;
  sleep_wash_minutes?: number;
  nap_sufficient_minutes?: number;
  campus_transfer_minutes?: number;
} = {}): PlanSettings {
  return planSettingsSchema.parse({
    periods: periodTimes(),
    sleep_wash_minutes: options.sleep_wash_minutes ?? 540,
    nap_sufficient_minutes: options.nap_sufficient_minutes ?? 60,
    stress_weights:
      options.stress_weights ?? stressWeightsSchema.parse({}),
    campus_transfer_minutes: options.campus_transfer_minutes ?? 30,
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
    selection_mode?: string;
    campus?: string;
    locked?: boolean;
    required?: boolean;
    name?: string | null;
  } = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: options.name === null ? "" : options.name ?? code,
    time_slots: slots,
    weeks: options.weeks ?? [],
    week_desc: options.week_desc ?? "",
    source: options.source ?? "catalog",
    capacity: options.capacity ?? 0,
    remaining: options.remaining ?? 0,
    enrolled: options.enrolled ?? 0,
    selection_mode: options.selection_mode ?? "",
    campus: options.campus ?? "",
    locked: options.locked ?? false,
    required: options.required ?? false,
  });
}

function makePlan(items: PlanItem[], planId = "plan-1"): Plan {
  return planSchema.parse({
    id: planId,
    name: "测试计划",
    items,
    created_at: FIXED_TS,
    updated_at: FIXED_TS,
  });
}

describe("单课选中概率", () => {
  it("课表来源始终选中", async () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 100);
    expect(result.days[0].expected_periods).toBe(2.0);
    expect(result.days[1].expected_periods).toBe(0.0);
  });

  it("目录课程余量为 0 永不选中", async () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 10,
      remaining: 0,
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 100);
    expect(result.days[0].expected_periods).toBe(0.0);
  });

  it("目录课程余量一半约为一半", async () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 2,
      remaining: 1,
      enrolled: 1,
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 1000);
    // 任务 016 口径 p=1/(1+1)=0.5，时长 2 节；固定种子下应接近 1.0 节。
    expect(result.days[0].expected_periods).toBeCloseTo(1.0, 1);
  });

  it("未刷新已选人数时用容量减余量回退（1/50 约 2%）", () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      capacity: 50,
      remaining: 1,
      enrolled: 0,
    });
    expect(selectionProbability(course)).toBeCloseTo(1 / 50);
  });

  it("真实已选人数优先于容量回退", () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      capacity: 50,
      remaining: 5,
      enrolled: 10,
    });
    // 回退会得到 45，真实 enrolled=10 时应为 5/(10+1)。
    expect(selectionProbability(course)).toBeCloseTo(5 / 11);
  });

  it("已选人数加一的口径（50/51）", () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      capacity: 100,
      remaining: 50,
      enrolled: 50,
    });
    expect(selectionProbability(course)).toBeCloseTo(50 / 51);
  });

  it("直选模式按余量正负取值", () => {
    const available = makeItem("A", [slot(1, 1, 2)], {
      capacity: 10,
      remaining: 1,
      selection_mode: "直选式",
    });
    const full = makeItem("B", [slot(1, 1, 2)], {
      capacity: 10,
      remaining: 0,
      selection_mode: "直选式",
    });
    expect(selectionProbability(available)).toBe(1);
    expect(selectionProbability(full)).toBe(0);
  });

  it("容量为 0 始终返回 0", async () => {
    const never = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 0,
      remaining: 0,
    });
    const always = makeItem("B", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 0,
      remaining: 3,
    });
    const neverResult = await analyzePlan(
      makePlan([never]),
      makeSettings(),
      100,
    );
    const alwaysResult = await analyzePlan(
      makePlan([always]),
      makeSettings(),
      100,
    );
    expect(neverResult.days[0].expected_periods).toBe(0.0);
    expect(alwaysResult.days[0].expected_periods).toBe(0.0);
  });

  it("锁定与必选始终选中", async () => {
    const locked = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 10,
      remaining: 0,
      locked: true,
    });
    const required = makeItem("B", [slot(1, 1, 2)], {
      weeks: [1],
      capacity: 10,
      remaining: 0,
      required: true,
    });
    const lockedResult = await analyzePlan(
      makePlan([locked]),
      makeSettings(),
      100,
    );
    const requiredResult = await analyzePlan(
      makePlan([required]),
      makeSettings(),
      100,
    );
    expect(lockedResult.days[0].expected_periods).toBe(2.0);
    expect(requiredResult.days[0].expected_periods).toBe(2.0);
  });
});

describe("满课", () => {
  it("1-8 节全占为满课", async () => {
    const course = makeItem("A", [slot(1, 1, 4), slot(1, 5, 4)], {
      weeks: [1],
      source: "schedule",
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 50);
    expect(result.days[0].full_day_probability).toBe(1.0);
    expect(result.days[1].full_day_probability).toBeLessThan(1.0);
  });

  it("缺第 8 节不算满课", async () => {
    const course = makeItem("A", [slot(1, 1, 4), slot(1, 5, 3)], {
      weeks: [1],
      source: "schedule",
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 50);
    expect(result.days[0].full_day_probability).toBe(0.0);
  });
});

describe("压力权重", () => {
  it("权重公式精确", async () => {
    const weights = stressWeightsSchema.parse({
      per_period: 1,
      early_penalty: 2,
      late_penalty: 3,
      consecutive_penalty: 0.5,
      campus_transfer_penalty: 0,
    });
    const course = makeItem("A", [slot(1, 1, 2), slot(1, 9, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([course]),
      makeSettings({ stress_weights: weights }),
      50,
    );
    // 4 节 + 早课 2 + 晚课 3 + 两个连续段各 (2-1) 共 1.0 = 10.0
    expect(result.days[0].expected_stress).toBe(10.0);
  });

  it("跨校区惩罚", async () => {
    const weights = stressWeightsSchema.parse({
      per_period: 1,
      early_penalty: 1,
      late_penalty: 0,
      consecutive_penalty: 0,
      campus_transfer_penalty: 2,
    });
    const first = makeItem("A", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [slot(1, 2, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "西区",
    });
    const result = await analyzePlan(
      makePlan([first, second]),
      makeSettings({ stress_weights: weights }),
      50,
    );
    // 2 节 + 早课 1 + 校区变化 1*2 = 5.0
    expect(result.days[0].expected_stress).toBe(5.0);
  });
});

describe("跨校区换课", () => {
  async function analyze(
    first: PlanItem,
    second: PlanItem,
    transfer = 30,
  ) {
    return analyzePlan(
      makePlan([first, second]),
      makeSettings({ campus_transfer_minutes: transfer }),
      10,
    );
  }

  it("间隔不足产生提示", async () => {
    const first = makeItem("A", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [slot(1, 2, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "西区",
    });
    const result = await analyze(first, second);
    const notes = result.notes.filter((note) => note.includes("换校区用时不足"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("周一");
    expect(notes[0]).toContain("第 1 节");
    expect(notes[0]).toContain("第 2 节");
    expect(notes[0]).toContain("实际间隔 10 分钟");
    expect(notes[0]).toContain("至少需要 30 分钟");
  });

  it("间隔充足不产生提示", async () => {
    const first = makeItem("A", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [slot(1, 3, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "西区",
    });
    const result = await analyze(first, second);
    expect(result.notes.some((note) => note.includes("换校区用时不足"))).toBe(
      false,
    );
  });

  it("同校区不产生提示", async () => {
    const first = makeItem("A", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [slot(1, 2, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const result = await analyze(first, second);
    expect(result.notes.some((note) => note.includes("换校区用时不足"))).toBe(
      false,
    );
  });

  it("周次不重叠不产生提示", async () => {
    const first = makeItem("A", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      campus: "东区",
    });
    const second = makeItem("B", [slot(1, 2, 1)], {
      weeks: [2],
      source: "schedule",
      campus: "西区",
    });
    const result = await analyze(first, second);
    expect(result.notes.some((note) => note.includes("换校区用时不足"))).toBe(
      false,
    );
  });
});

describe("时间窗口", () => {
  async function build() {
    const dayOne = makeItem(
      "A",
      [
        slot(1, 4, 1),
        slot(1, 5, 1),
        slot(1, 8, 1),
        slot(1, 9, 1),
        slot(1, 12, 1),
      ],
      { weeks: [1], source: "schedule" },
    );
    const dayTwo = makeItem("B", [slot(2, 1, 1)], {
      weeks: [1],
      source: "schedule",
    });
    return analyzePlan(makePlan([dayOne, dayTwo]), makeSettings(), 20);
  }

  it("午休、晚餐与过夜", async () => {
    const result = await build();
    const dayOne = result.days[0];
    // 默认作息：4 节 11:55 结束，5 节 13:50 开始 → 115 分钟
    expect(dayOne.lunch_window_minutes).toBe(115);
    // 8 节 17:30 结束，9 节 17:40 开始 → 10 分钟
    expect(dayOne.dinner_window_minutes).toBe(10);
    // 12 节 21:55 结束，次日 1 节 08:15 开始 → 620 - 540 = 80 分钟
    expect(dayOne.overnight_free_minutes).toBe(80);
    expect(dayOne.nap_sufficient_probability).toBe(1.0);
  });

  it("任一端无课时窗口为空", async () => {
    const result = await build();
    const dayTwo = result.days[1];
    expect(dayTwo.lunch_window_minutes).toBeNull();
    expect(dayTwo.dinner_window_minutes).toBeNull();
    expect(dayTwo.overnight_free_minutes).toBeNull();
    expect(dayTwo.nap_sufficient_probability).toBeNull();
    expect(result.days[6].overnight_free_minutes).toBeNull();
  });

  it("过夜窗口不小于 0", async () => {
    const course = makeItem("A", [slot(1, 12, 1)], {
      weeks: [1],
      source: "schedule",
    });
    const nextDay = makeItem("B", [slot(2, 1, 1)], {
      weeks: [1],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([course, nextDay]),
      makeSettings({ sleep_wash_minutes: 1440 }),
      5,
    );
    expect(result.days[0].overnight_free_minutes).toBe(0);
  });
});

describe("周次过滤", () => {
  it("周次折线按课程周次过滤", async () => {
    const first = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const second = makeItem("B", [slot(2, 1, 2)], {
      weeks: [2, 3],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([first, second]),
      makeSettings(),
      50,
    );
    expect(result.weeks.map((point) => point.week)).toEqual([1, 2, 3]);
    expect(result.weeks[0].expected_periods).toBeCloseTo(2 / 7, 3);
    expect(result.weeks[1].expected_periods).toBeCloseTo(4 / 7, 3);
    expect(result.weeks[2].expected_periods).toBeCloseTo(2 / 7, 3);
    expect(result.weeks[0].weekly_total_stress).toBeCloseTo(3.5, 3);
    expect(result.weeks[1].weekly_total_stress).toBeCloseTo(7.0, 3);
    expect(result.weeks[2].weekly_total_stress).toBeCloseTo(3.5, 3);
  });

  it("解析失败计入全学期并加提示", async () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [],
      week_desc: "外星周次",
      source: "schedule",
    });
    const result = await analyzePlan(makePlan([course]), makeSettings(), 20);
    expect(result.weeks).toHaveLength(settings.defaultTotalWeeks);
    for (const point of result.weeks) {
      expect(point.expected_periods).toBeCloseTo(2 / 7, 3);
    }
    expect(
      result.notes.some(
        (note) => note.includes("外星周次") && note.includes("全学期"),
      ),
    ).toBe(true);
  });
});

describe("冲突", () => {
  it("共享周次内重叠", async () => {
    const first = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const second = makeItem("B", [slot(1, 2, 2)], {
      weeks: [2, 3],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([first, second]),
      makeSettings(),
      10,
    );
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].course_a).toBe("A/01");
    expect(result.conflicts[0].course_b).toBe("B/01");
    expect(result.conflicts[0].weekday).toBe(1);
    expect(result.conflicts[0].overlap_periods).toEqual([2]);
  });

  it("周次不相交不冲突", async () => {
    const first = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const second = makeItem("B", [slot(1, 1, 2)], {
      weeks: [3, 4],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([first, second]),
      makeSettings(),
      10,
    );
    expect(result.conflicts).toEqual([]);
  });

  it("未解析周次视为全学期", async () => {
    const first = makeItem("A", [slot(1, 1, 2)], {
      weeks: [],
      source: "schedule",
    });
    const second = makeItem("B", [slot(1, 2, 2)], {
      weeks: [9],
      source: "schedule",
    });
    const result = await analyzePlan(
      makePlan([first, second]),
      makeSettings(),
      10,
    );
    expect(result.conflicts).toHaveLength(1);
  });
});

describe("提示与可复现性", () => {
  it("记录缺失数据的提示", async () => {
    const noTime = makeItem("A", [], { weeks: [1], source: "schedule" });
    const noName = makeItem("B", [slot(1, 1, 1)], {
      weeks: [1],
      source: "schedule",
      name: null,
    });
    const result = await analyzePlan(
      makePlan([noTime, noName]),
      makeSettings(),
      10,
    );
    expect(result.notes.some((note) => note.includes("缺少上课时间"))).toBe(
      true,
    );
    expect(result.notes.some((note) => note.includes("缺少课程名"))).toBe(
      true,
    );
  });

  it("空计划提示", async () => {
    const result = await analyzePlan(makePlan([]), makeSettings(), 5);
    expect(result.days).toHaveLength(7);
    expect(result.notes).toContain("计划为空，未包含任何课程");
  });

  it("固定种子可复现", async () => {
    const schedule = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const uncertain = makeItem("B", [slot(2, 5, 2)], {
      weeks: [2, 3],
      capacity: 3,
      remaining: 2,
    });
    const plan = makePlan([schedule, uncertain]);
    const first = await analyzePlan(plan, makeSettings(), 100);
    const second = await analyzePlan(plan, makeSettings(), 100);
    const { generated_at: _firstTs, ...firstRest } = first;
    const { generated_at: _secondTs, ...secondRest } = second;
    expect(firstRest).toEqual(secondRest);
  });

  it("迭代次数校验", async () => {
    const plan = makePlan([]);
    for (const bad of [0, -1, 5001, "100"] as unknown as number[]) {
      await expect(analyzePlan(plan, makeSettings(), bad)).rejects.toThrow();
    }
    expect((await analyzePlan(plan, makeSettings(), 1)).iterations).toBe(1);
  });
});

describe("分片与边界", () => {
  it("分析过程中让出事件循环", async () => {
    const course = makeItem("A", [slot(1, 1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    let timerFired = false;
    const timer = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerFired = true;
        resolve();
      }, 0);
    });

    let yields = 0;
    const task = analyzePlan(makePlan([course]), makeSettings(), 100, {
      yieldEvery: 1,
      onYield: () => {
        yields += 1;
      },
    });

    await timer;
    expect(timerFired).toBe(true);
    const result = await task;
    expect(yields).toBeGreaterThan(0);
    expect(result.days).toHaveLength(7);
  });

  it("全同概率多次调用的数值有限且可复现", async () => {
    const items = Array.from({ length: 4 }, (_, index) =>
      makeItem(`C${index}`, [slot(index + 1, 1, 2)], {
        weeks: [1],
        capacity: 10,
        remaining: 5,
      }),
    );
    const first = await analyzePlan(makePlan(items), makeSettings(), 200);
    const second = await analyzePlan(makePlan(items), makeSettings(), 200);
    for (const point of first.days) {
      expect(Number.isFinite(point.expected_periods)).toBe(true);
      expect(Number.isFinite(point.expected_stress)).toBe(true);
      expect(Number.isFinite(point.full_day_probability)).toBe(true);
    }
    const { generated_at: _firstTs, ...firstRest } = first;
    const { generated_at: _secondTs, ...secondRest } = second;
    expect(firstRest).toEqual(secondRest);
  });
});
