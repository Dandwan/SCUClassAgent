import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  courseInfoSchema,
  courseQuerySchema,
  optimizeRequestSchema,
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
  ConstantReadOnlyError,
  CourseResolutionError,
  IneligibleItemError,
  LoginRequiredError,
  PlanTools,
  type FetchAvailableCoursesFn,
  type RefreshEnrollmentsFn,
  type ResolvePlanItemFn,
  type ScheduleItemsFn,
} from "../src/plans/tools.js";
import { CourseCache } from "../src/cache/cacheManager.js";

const FIXED_TS = "2026-01-01T00:00:00+00:00";

let dir: string;
let store: PlanStore;
let cache: CourseCache;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-plan-tools-"));
  store = new PlanStore({ baseDir: dir, logger: { warn() {} } });
  cache = new CourseCache({ dir: join(dir, "courses") });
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
    courseCache?: CourseCache;
    refreshEnrollments?: RefreshEnrollmentsFn;
  } = {},
): PlanTools {
  return new PlanTools({
    store,
    resolvePlanItem: options.resolvePlanItem,
    scheduleItems: options.scheduleItems,
    fetchAvailableCourses: options.fetchAvailableCourses,
    courseCache: options.courseCache ?? cache,
    refreshEnrollments: options.refreshEnrollments,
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

  it("课程位置完全落在格内才匹配", async () => {
    const result = await search({
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });
    expect(result.map((course) => course.course_code)).toEqual(["C1"]);
  });

  it("课程位置跨越格外不匹配", async () => {
    const result = await search({ slots: [{ weekday: 1, period: 1 }] });
    expect(result.map((course) => course.course_code)).toEqual([]);
  });

  it("多段课程需每段都落在格内", async () => {
    const multi = courseInfoSchema.parse({
      course_code: "M1",
      seq_code: "01",
      name: "多段课程",
      credit: 2.0,
      time_slots: [slot(1, 1, 2), slot(3, 5, 2)],
      capacity: 10,
      remaining: 5,
    });
    const searchMulti = (query: Record<string, unknown>) =>
      makeTools({
        fetchAvailableCourses: async () => [multi],
      }).searchCourses({}, courseQuerySchema.parse(query));

    const both = await searchMulti({
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
        { weekday: 3, period: 5 },
        { weekday: 3, period: 6 },
      ],
    });
    expect(both.map((course) => course.course_code)).toEqual(["M1"]);

    const onlyFirst = await searchMulti({
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });
    expect(onlyFirst.map((course) => course.course_code)).toEqual([]);
  });

  it("空 slots 不过滤", async () => {
    const result = await search({ slots: [] });
    expect(result.map((course) => course.course_code)).toEqual([
      "C1",
      "C2",
      "C3",
    ]);
  });

  it("课程位置与 weekdays/节次范围叠加", async () => {
    const byWeekday = await search({
      weekdays: [1],
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });
    expect(byWeekday.map((course) => course.course_code)).toEqual(["C1"]);

    const byPeriod = await search({
      period_from: 1,
      period_to: 4,
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });
    expect(byPeriod.map((course) => course.course_code)).toEqual(["C1"]);

    const conflict = await search({
      weekdays: [3],
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });
    expect(conflict.map((course) => course.course_code)).toEqual([]);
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

describe("人数刷新与课程同步", () => {
  const refreshCourses: CourseInfo[] = [
    courseInfoSchema.parse({
      course_code: "R1",
      seq_code: "01",
      name: "刷新课程一",
      time_slots: [slot(1, 1, 2)],
      capacity: 10,
      enrolled: 1,
      remaining: 5,
    }),
    courseInfoSchema.parse({
      course_code: "R2",
      seq_code: "01",
      name: "刷新课程二",
      time_slots: [slot(2, 5, 2)],
      capacity: 10,
      enrolled: 2,
      remaining: 5,
    }),
  ];

  function fakeRefresh(
    seen: string[],
    value = 42,
  ): RefreshEnrollmentsFn {
    return async (_client, targets) => {
      for (const target of targets) {
        target.enrolled = value;
        seen.push(`${target.course_code}/${target.seq_code}`);
      }
      return { updated: targets.length, failed: 0 };
    };
  }

  it("刷新全部缓存课程并写入新鲜度", async () => {
    await cache.set("free", refreshCourses);
    const seen: string[] = [];
    const tools = makeTools({
      courseCache: cache,
      refreshEnrollments: fakeRefresh(seen),
    });

    const summary = await tools.refreshEnrollments({}, "free");

    expect(summary).toMatchObject({
      mode: "free",
      updated: 2,
      failed: 0,
      total: 2,
      stale: false,
    });
    expect(typeof summary.updated_at).toBe("number");
    expect(seen).toEqual(["R1/01", "R2/01"]);
    const stored = await cache.get("free");
    expect(stored!.map((course) => course.enrolled)).toEqual([42, 42]);
  });

  it("courseCodes 只刷新匹配的课程", async () => {
    await cache.set("free", refreshCourses);
    const seen: string[] = [];
    const tools = makeTools({
      courseCache: cache,
      refreshEnrollments: fakeRefresh(seen, 7),
    });

    const summary = await tools.refreshEnrollments({}, "free", ["R1"]);

    expect(summary).toMatchObject({ updated: 1, failed: 0, total: 1 });
    expect(seen).toEqual(["R1/01"]);
    const stored = await cache.get("free");
    expect(stored!.find((course) => course.course_code === "R2")!.enrolled).toBe(
      2,
    );
  });

  it("无缓存时返回 0 并提示先同步", async () => {
    const tools = makeTools({ refreshEnrollments: fakeRefresh([]) });
    const summary = await tools.refreshEnrollments({}, "free");
    expect(summary).toMatchObject({ updated: 0, failed: 0, total: 0 });
    expect(String(summary.message)).toContain("sync_courses");
  });

  it("12 小时内的记录视为新鲜，缺失视为过期", async () => {
    const tools = makeTools();
    expect((await tools.enrollmentFreshness("free")).stale).toBe(true);

    await cache.set("free", [], undefined, Date.now());
    const fresh = await tools.enrollmentFreshness("free");
    expect(fresh.stale).toBe(false);
    expect(typeof fresh.enrollments_updated_at).toBe("number");

    await cache.set(
      "free",
      [],
      undefined,
      Date.now() - 13 * 60 * 60 * 1000,
    );
    expect((await tools.enrollmentFreshness("free")).stale).toBe(true);
  });

  it("syncCourses 拉取课程并刷新，只返回计数摘要", async () => {
    await cache.set("free", refreshCourses);
    const courses = refreshCourses.map((course) => ({ ...course }));
    const seen: string[] = [];
    const tools = makeTools({
      courseCache: cache,
      fetchAvailableCourses: async () => courses,
      refreshEnrollments: fakeRefresh(seen, 9),
    });

    const summary = await tools.syncCourses({}, "free", true);

    expect(summary).toMatchObject({
      mode: "free",
      updated: 2,
      failed: 0,
      total: 2,
      stale: false,
    });
    expect(summary).not.toHaveProperty("courses");
    expect(seen).toEqual(["R1/01", "R2/01"]);
  });

  it("syncCourses 可关闭人数刷新", async () => {
    await cache.set("free", refreshCourses);
    const tools = makeTools({
      courseCache: cache,
      fetchAvailableCourses: async () =>
        refreshCourses.map((course) => ({ ...course })),
      refreshEnrollments: fakeRefresh([]),
    });

    const summary = await tools.syncCourses({}, "free", false);

    expect(summary).toMatchObject({ updated: 0, failed: 0, total: 2 });
    expect(summary).not.toHaveProperty("courses");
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

describe("AI 恒定只读守卫", () => {
  async function seedConstant(
    items: PlanItem[] = [makeItem("C1", [slot(1, 1, 2)])],
  ): Promise<Plan> {
    const [created, plan] = await store.createConstantPlan("cid", items);
    expect(created).toBe(true);
    return plan!;
  }

  it("恒定课表上的所有 AI 写操作被拒绝，手动仍可编辑", async () => {
    const constant = await seedConstant();
    const tools = makeTools();
    const addRequest = planItemAddRequestSchema.parse({
      course_code: "A",
      seq_code: "01",
    });

    await expect(
      tools.addItems("cid", constant.id, [addRequest], {
        client: {},
        source: "ai",
      }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.addItems("cid", constant.id, [addRequest], {
        client: {},
        source: "ai",
        replace: true,
      }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.removeItems("cid", constant.id, [["C1", "01"]], {
        source: "ai",
      }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.patchItem(
        "cid",
        constant.id,
        "C1",
        "01",
        { locked: true },
        { source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.replaceItem(
        "cid",
        constant.id,
        "C1",
        "01",
        planItemReplaceRequestSchema.parse({
          old_course_code: "C1",
          old_seq_code: "01",
          new_course_code: "A",
          new_seq_code: "01",
        }),
        { client: {}, source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.duplicatePlan("cid", constant.id, { source: "ai" }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.setPlanKind("cid", constant.id, "candidate", { source: "ai" }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.optimizePlan(
        "cid",
        constant.id,
        optimizeRequestSchema.parse({ candidate_limit: 10, apply: false }),
        { client: {}, source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);

    // 手动来源不受守卫限制。
    const manual = await tools.patchItem("cid", constant.id, "C1", "01", {
      locked: true,
    });
    expect(manual.items[0].locked).toBe(true);
  });

  it("候选方案中的恒定课程项拒绝 AI 删除/patch/替换/整体替换", async () => {
    await seedConstant();
    const candidate = await store.createPlan("cid", "候选");
    expect(candidate.items[0].constant).toBe(true);
    const tools = makeTools();

    await expect(
      tools.removeItems("cid", candidate.id, [["C1", "01"]], {
        source: "ai",
      }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.patchItem(
        "cid",
        candidate.id,
        "C1",
        "01",
        { required: true },
        { source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.replaceItem(
        "cid",
        candidate.id,
        "C1",
        "01",
        planItemReplaceRequestSchema.parse({
          old_course_code: "C1",
          old_seq_code: "01",
          new_course_code: "B",
          new_seq_code: "01",
        }),
        { client: {}, source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
    await expect(
      tools.addItems(
        "cid",
        candidate.id,
        [planItemAddRequestSchema.parse({ course_code: "B", seq_code: "01" })],
        { client: {}, source: "ai", replace: true },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
  });

  it("AI 加课命中恒定课表课程时拒绝", async () => {
    // 先建候选（此时没有恒定课表，不会被种子课程占位），再建含 C1 的恒定课表。
    const candidate = await store.createPlan("cid", "候选");
    await seedConstant();
    const tools = makeTools({
      resolvePlanItem: resolver(
        new Map([["C1/01", makeItem("C1", [slot(2, 5, 2)])]]),
      ),
    });
    await expect(
      tools.addItems(
        "cid",
        candidate.id,
        [planItemAddRequestSchema.parse({ course_code: "C1", seq_code: "01" })],
        { client: {}, source: "ai" },
      ),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);
  });

  it("AI 回滚涉及恒定课程时拒绝", async () => {
    await seedConstant();
    const candidate = await store.createPlan("cid", "候选");
    const versions = await store.listVersions("cid", candidate.id);
    const versionId = versions[0]!.version_id;

    await expect(
      makeTools().restoreVersion("cid", candidate.id, versionId, {
        source: "ai",
      }),
    ).rejects.toBeInstanceOf(ConstantReadOnlyError);

    // 手动回滚仍允许。
    const restored = await makeTools().restoreVersion(
      "cid",
      candidate.id,
      versionId,
    );
    expect(restored.items.some((item) => item.constant)).toBe(true);
  });

  it("优化写回保留恒定课程并计入约束占用", async () => {
    await seedConstant([makeItem("C1", [slot(1, 1, 2)], { credit: 3.0 })]);
    const candidate = await store.createPlan("cid", "候选");
    expect(candidate.items[0].constant).toBe(true);

    const tools = makeTools({
      fetchAvailableCourses: async () => [
        courseInfoSchema.parse({
          course_code: "D1",
          seq_code: "01",
          name: "新课程",
          credit: 2.0,
          time_slots: [slot(3, 5, 2)],
          capacity: 10,
          remaining: 5,
        }),
      ],
    });

    const result = await tools.optimizePlan(
      "cid",
      candidate.id,
      optimizeRequestSchema.parse({ candidate_limit: 10, apply: true }),
      { client: {}, source: "ai" },
    );
    expect(result.applied).toBe(true);
    expect(result.notes.some((note) => note.includes("恒定课程"))).toBe(true);

    const stored = await store.getPlan("cid", candidate.id);
    const codes = stored!.items.map((item) => item.course_code).sort();
    expect(codes).toEqual(["C1", "D1"]);
    expect(stored!.items.find((item) => item.course_code === "C1")!.constant).toBe(
      true,
    );
  });

  it("临时清理只删临时方案", async () => {
    const temporary = await store.createPlan(
      "cid",
      "临时",
      [],
      "manual",
      "",
      "temporary",
    );
    const candidate = await store.createPlan("cid", "候选");
    const tools = makeTools();
    const result = await tools.cleanupTemporaryPlans("cid");
    expect(result.deleted).toBe(1);
    expect(result.plan_ids).toEqual([temporary.id]);
    expect(await store.getPlan("cid", candidate.id)).not.toBeNull();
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
