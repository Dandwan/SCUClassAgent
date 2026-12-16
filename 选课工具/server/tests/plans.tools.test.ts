import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  courseInfoSchema,
  courseQuerySchema,
  planItemAddRequestSchema,
  planItemReplaceRequestSchema,
  planItemSchema,
  planSchema,
  planSettingsSchema,
  timeSlotSchema,
  type CourseInfo,
  type Plan,
  type PlanItem,
  type TimeSlot,
} from "../src/models/schemas.js";
import {
  PlanStore,
  DuplicateItemError,
  ItemNotFoundError,
} from "../src/plans/store.js";
import {
  CourseResolutionError,
  IneligibleItemError,
  LoginRequiredError,
  PlanTools,
  type FetchAvailableCoursesFn,
  type ResolvePlanItemFn,
  type ScheduleItemsFn,
} from "../src/plans/tools.js";

const FIXED_TS = "2026-01-01T00:00:00+00:00";

let dir: string;
let store: PlanStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-plan-tools-"));
  store = new PlanStore({ baseDir: dir, logger: { warn() {} } });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function slot(weekday: number, start: number, duration: number): TimeSlot {
  return timeSlotSchema.parse({
    weekday,
    start_period: start,
    duration,
  });
}

interface ItemOverrides {
  seq?: string;
  credit?: number;
  weeks?: number[];
  name?: string;
  remaining?: number;
  capacity?: number;
}

function makeItem(
  code: string,
  slots: TimeSlot[],
  overrides: ItemOverrides = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: overrides.seq ?? "01",
    name: overrides.name ?? code,
    credit: overrides.credit ?? 1.0,
    time_slots: slots,
    weeks: overrides.weeks ?? [],
    capacity: overrides.capacity ?? 10,
    remaining: overrides.remaining ?? 5,
    source: "catalog",
  });
}

function scheduleItem(
  code: string,
  slots: TimeSlot[],
  overrides: { name?: string; weeks?: number[] } = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: overrides.name ?? code,
    time_slots: slots,
    weeks: overrides.weeks ?? [],
    capacity: 0,
    enrolled: 0,
    remaining: 0,
    source: "schedule",
  });
}

function makePlan(items: readonly PlanItem[]): Plan {
  return planSchema.parse({
    id: "plan-1",
    name: "测试计划",
    items,
    created_at: FIXED_TS,
    updated_at: FIXED_TS,
  });
}

function resolver(mapping: Map<string, PlanItem>): ResolvePlanItemFn {
  return async (_client, courseCode, seqCode) =>
    mapping.get(`${courseCode}/${seqCode}`) ?? null;
}

function makeTools(
  options: {
    resolvePlanItem?: ResolvePlanItemFn;
    scheduleItems?: ScheduleItemsFn;
    fetchAvailableCourses?: FetchAvailableCoursesFn;
  } = {},
): PlanTools {
  return new PlanTools({
    store,
    resolvePlanItem: options.resolvePlanItem,
    scheduleItems: options.scheduleItems,
    fetchAvailableCourses: options.fetchAvailableCourses,
  });
}

const settings = planSettingsSchema.parse({});

describe("searchCourses", () => {
  const courses: CourseInfo[] = [
    courseInfoSchema.parse({
      course_code: "C1",
      seq_code: "01",
      name: "课程一",
      credit: 3.0,
      time_slots: [slot(1, 1, 2)],
      capacity: 10,
      remaining: 5,
      course_category: "通识",
    }),
    courseInfoSchema.parse({
      course_code: "C2",
      seq_code: "01",
      name: "课程二",
      credit: 1.0,
      time_slots: [slot(2, 9, 2)],
      capacity: 10,
      remaining: 0,
    }),
    courseInfoSchema.parse({
      course_code: "C3",
      seq_code: "01",
      name: "课程三",
      credit: 2.0,
      time_slots: [slot(3, 5, 2)],
      capacity: 10,
      remaining: 2,
    }),
  ];

  const search = (query: Record<string, unknown>) =>
    makeTools({
      fetchAvailableCourses: async () => courses,
    }).searchCourses({}, courseQuerySchema.parse(query));

  it("按星期过滤", async () => {
    const result = await search({ weekdays: [1, 3] });
    expect(result.map((course) => course.course_code)).toEqual(["C1", "C3"]);
  });

  it("按节次范围过滤", async () => {
    const result = await search({ period_from: 1, period_to: 4 });
    expect(result.map((course) => course.course_code)).toEqual(["C1"]);
  });

  it("按学分与余量过滤", async () => {
    const result = await search({ min_credit: 2.0, only_available: true });
    expect(result.map((course) => course.course_code)).toEqual(["C1", "C3"]);
  });

  it("分页 offset/limit", async () => {
    const result = await search({ limit: 1, offset: 1 });
    expect(result.map((course) => course.course_code)).toEqual(["C2"]);
  });

  it("返回紧凑摘要字段", async () => {
    const result = await search({ limit: 1 });
    const summary = result[0];
    for (const key of [
      "course_code",
      "seq_code",
      "name",
      "teachers",
      "credit",
      "time_slots",
      "remaining",
      "course_category",
      "restriction",
    ]) {
      expect(summary).toHaveProperty(key);
    }
    const slots = summary.time_slots as TimeSlot[];
    expect(slots[0].weekday).toBe(1);
  });
});

describe("previewAdd", () => {
  it("报告冲突与加入后指标", () => {
    const tools = makeTools();
    const plan = makePlan([makeItem("A", [slot(1, 1, 2)])]);
    const candidate = makeItem("B", [slot(1, 2, 2)]);
    const result = tools.previewAdd(plan, candidate, settings);

    expect(result.selectable).toBe(false);
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].overlap_periods).toEqual([2]);
    expect(result.would_add?.course_code).toBe("B");
    expect(result.plan_metrics_after.days[0].occupied_periods).toEqual([
      1, 2, 3,
    ]);
  });

  it("无冲突时可选", () => {
    const tools = makeTools();
    const plan = makePlan([makeItem("A", [slot(1, 1, 2)])]);
    const candidate = makeItem("B", [slot(2, 5, 2)]);
    const result = tools.previewAdd(plan, candidate, settings);
    expect(result.selectable).toBe(true);
    expect(result.conflicts).toEqual([]);
    expect(result.plan_metrics_after.free_weekdays).toHaveLength(5);
  });
});

describe("批量写操作", () => {
  it("批量加课并可检出重复", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const mapping = new Map<string, PlanItem>([
      ["A/01", makeItem("A", [slot(1, 1, 2)])],
      ["B/01", makeItem("B", [slot(2, 5, 2)])],
    ]);
    const tools = makeTools({ resolvePlanItem: resolver(mapping) });

    const updated = await tools.addItems(
      "cid",
      plan.id,
      [
        planItemAddRequestSchema.parse({ course_code: "A", seq_code: "01" }),
        planItemAddRequestSchema.parse({ course_code: "B", seq_code: "01" }),
      ],
      { client: {} },
    );
    expect(updated.items.map((item) => item.course_code).sort()).toEqual([
      "A",
      "B",
    ]);

    await expect(
      tools.addItems(
        "cid",
        plan.id,
        [planItemAddRequestSchema.parse({ course_code: "A", seq_code: "01" })],
        { client: {} },
      ),
    ).rejects.toBeInstanceOf(DuplicateItemError);
  });

  it("未登录拒绝加课", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const tools = makeTools();
    await expect(
      tools.addItems(
        "cid",
        plan.id,
        [planItemAddRequestSchema.parse({ course_code: "A", seq_code: "01" })],
        { client: null },
      ),
    ).rejects.toBeInstanceOf(LoginRequiredError);
  });

  it("未知课程抛解析错误", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const tools = makeTools({ resolvePlanItem: resolver(new Map()) });
    await expect(
      tools.addItems(
        "cid",
        plan.id,
        [planItemAddRequestSchema.parse({ course_code: "X", seq_code: "00" })],
        { client: {} },
      ),
    ).rejects.toBeInstanceOf(CourseResolutionError);
  });

  it("不可选课程需要 force", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const full = makeItem("F", [slot(1, 1, 2)], { remaining: 0 });
    const mapping = new Map<string, PlanItem>([["F/01", full]]);
    const tools = makeTools({ resolvePlanItem: resolver(mapping) });

    await expect(
      tools.addItems(
        "cid",
        plan.id,
        [planItemAddRequestSchema.parse({ course_code: "F", seq_code: "01" })],
        { client: {} },
      ),
    ).rejects.toBeInstanceOf(IneligibleItemError);

    const forced = await tools.addItems(
      "cid",
      plan.id,
      [
        planItemAddRequestSchema.parse({
          course_code: "F",
          seq_code: "01",
          force: true,
        }),
      ],
      { client: {} },
    );
    expect(forced.items[0].forced).toBe(true);
    expect(forced.items[0].selectable).toBe(false);
  });

  it("replace=true 替换全部课程", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const mapping = new Map<string, PlanItem>([
      ["A/01", makeItem("A", [slot(1, 1, 2)])],
      ["B/01", makeItem("B", [slot(2, 5, 2)])],
    ]);
    const tools = makeTools({ resolvePlanItem: resolver(mapping) });

    await tools.addItems(
      "cid",
      plan.id,
      [planItemAddRequestSchema.parse({ course_code: "A", seq_code: "01" })],
      { client: {} },
    );
    const replaced = await tools.addItems(
      "cid",
      plan.id,
      [planItemAddRequestSchema.parse({ course_code: "B", seq_code: "01" })],
      { replace: true, client: {} },
    );
    expect(replaced.items.map((item) => item.course_code)).toEqual(["B"]);
  });

  it("批量删课", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const mapping = new Map<string, PlanItem>([
      ["A/01", makeItem("A", [slot(1, 1, 2)])],
      ["B/01", makeItem("B", [slot(2, 5, 2)])],
    ]);
    const tools = makeTools({ resolvePlanItem: resolver(mapping) });
    await tools.addItems(
      "cid",
      plan.id,
      [
        planItemAddRequestSchema.parse({ course_code: "A", seq_code: "01" }),
        planItemAddRequestSchema.parse({ course_code: "B", seq_code: "01" }),
      ],
      { client: {} },
    );

    const updated = await tools.removeItems("cid", plan.id, [["A", "01"]]);
    expect(updated.items.map((item) => item.course_code)).toEqual(["B"]);

    await expect(
      tools.removeItems("cid", plan.id, [["Z", "99"]]),
    ).rejects.toBeInstanceOf(ItemNotFoundError);
  });

  it("替换单门课程", async () => {
    const plan = await store.createPlan("cid", "计划", [
      makeItem("A", [slot(1, 1, 2)]),
    ]);
    const mapping = new Map<string, PlanItem>([
      ["C/01", makeItem("C", [slot(3, 5, 2)])],
    ]);
    const tools = makeTools({ resolvePlanItem: resolver(mapping) });
    const updated = await tools.replaceItem(
      "cid",
      plan.id,
      "A",
      "01",
      planItemReplaceRequestSchema.parse({
        old_course_code: "A",
        old_seq_code: "01",
        new_course_code: "C",
        new_seq_code: "01",
      }),
      { client: {} },
    );
    expect(updated.items.map((item) => item.course_code)).toEqual(["C"]);
  });

  it("计划指标", async () => {
    const plan = await store.createPlan("cid", "计划", [
      makeItem("A", [slot(1, 1, 2)], { credit: 3.0 }),
    ]);
    const tools = makeTools();
    const metrics = await tools.planMetrics("cid", plan.id);
    expect(metrics.days[0].occupied_periods).toEqual([1, 2]);
    expect(metrics.total_credit).toBeCloseTo(3.0, 6);
  });
});

describe("selectPreflight", () => {
  async function run(
    items: PlanItem[],
    current: PlanItem[],
  ): Promise<Awaited<ReturnType<PlanTools["selectPreflight"]>>> {
    const plan = await store.createPlan("cid", "计划", items);
    const tools = makeTools({
      scheduleItems: async () => current,
    });
    return tools.selectPreflight("cid", plan.id, {});
  }

  it("跳过已在课表中的课程", async () => {
    const result = await run(
      [makeItem("A", [slot(1, 1, 2)])],
      [scheduleItem("A", [slot(3, 5, 2)])],
    );
    expect(result.skipped.map((item) => item.course_code)).toEqual(["A"]);
    expect(result.candidates).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.skipped[0].reasons[0]).toContain("已在当前课表中");
  });

  it("与课表冲突时失败", async () => {
    const result = await run(
      [makeItem("B", [slot(1, 1, 2)])],
      [scheduleItem("A", [slot(1, 1, 2)])],
    );
    expect(result.failed.map((item) => item.course_code)).toEqual(["B"]);
    expect(result.candidates).toEqual([]);
    expect(
      result.failed[0].reasons.some((reason) => reason.includes("时间冲突")),
    ).toBe(true);
  });

  it("候选之间冲突时保留先出现者", async () => {
    const result = await run(
      [makeItem("C", [slot(1, 1, 2)]), makeItem("D", [slot(1, 2, 2)])],
      [],
    );
    expect(result.candidates.map((item) => item.course_code)).toEqual(["C"]);
    expect(result.failed.map((item) => item.course_code)).toEqual(["D"]);
    expect(
      result.failed[0].reasons.some((reason) => reason.includes("时间冲突")),
    ).toBe(true);
  });

  it("空计划返回空分组", async () => {
    const result = await run([], [scheduleItem("A", [slot(1, 1, 2)])]);
    expect(result.candidates).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.failed).toEqual([]);
  });

  it("余量不足进入 failed", async () => {
    const result = await run(
      [makeItem("F", [slot(2, 5, 2)], { remaining: 0 })],
      [],
    );
    expect(result.failed.map((item) => item.course_code)).toEqual(["F"]);
    expect(
      result.failed[0].reasons.some((reason) => reason.includes("课余量")),
    ).toBe(true);
  });

  it("需要登录", async () => {
    const plan = await store.createPlan("cid", "计划", []);
    const tools = makeTools();
    await expect(
      tools.selectPreflight("cid", plan.id, null),
    ).rejects.toBeInstanceOf(LoginRequiredError);
  });
});
