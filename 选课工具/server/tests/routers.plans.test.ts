import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import {
  courseInfoSchema,
  planItemSchema,
  scheduleCourseSchema,
  timeSlotSchema,
  type CourseInfo,
  type PlanItem,
  type ScheduleCourse,
  type TimeSlot,
} from "../src/models/schemas.js";
import { PlanStore } from "../src/plans/store.js";
import type { ResolvePlanItemFn } from "../src/plans/tools.js";
import { plansRoutes } from "../src/routers/plans.js";

const HEADERS_A = { "x-client-id": "client-api-0001" };
const HEADERS_B = { "x-client-id": "client-api-0002" };
const HEADERS_C = { "x-client-id": "client-api-0003" };

let tempDir: string;
let store: PlanStore;
let app: FastifyInstance;
let loggedIn: boolean;
let resolverImpl: ResolvePlanItemFn;
let scheduleItemsImpl: (client: unknown) => Promise<PlanItem[]>;
let fetchScheduleImpl: (client: unknown) => Promise<ScheduleCourse[]>;
let fetchCoursesImpl: (client: unknown) => Promise<CourseInfo[]>;

function slot(weekday: number, start: number, duration: number): TimeSlot {
  return timeSlotSchema.parse({
    weekday,
    start_period: start,
    duration,
  });
}

function makeItem(
  code: string,
  slots: TimeSlot[] = [],
  overrides: Record<string, unknown> = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: "01",
    name: code,
    time_slots: slots,
    capacity: 10,
    remaining: 5,
    source: "catalog",
    ...overrides,
  });
}

function mappingResolver(
  mapping: Map<string, PlanItem>,
): ResolvePlanItemFn {
  return async (_client, courseCode, seqCode) =>
    mapping.get(`${courseCode}/${seqCode}`) ?? null;
}

async function request(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  payload?: unknown,
  headers: Record<string, string> = HEADERS_A,
) {
  return app.inject({
    method,
    url,
    headers,
    payload: payload as object | undefined,
  });
}

async function createPlan(
  name = "计划",
  headers: Record<string, string> = HEADERS_A,
): Promise<{ id: string; name: string }> {
  const response = await request("POST", "/api/plans", { name }, headers);
  expect(response.statusCode).toBe(200);
  return response.json().data as { id: string; name: string };
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-plans-router-"));
  store = new PlanStore({ baseDir: tempDir, logger: { warn() {} } });
  loggedIn = true;
  resolverImpl = async () => null;
  scheduleItemsImpl = async () => [];
  fetchScheduleImpl = async () => [];
  fetchCoursesImpl = async () => [];

  const manager = {
    isLoggedIn: async (): Promise<boolean> => loggedIn,
    getOrCreate: async (): Promise<unknown> => ({}),
  };

  app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(plansRoutes, {
    prefix: "/api",
    store,
    manager,
    resolvePlanItem: (client, courseCode, seqCode) =>
      resolverImpl(client, courseCode, seqCode),
    scheduleItems: (client) => scheduleItemsImpl(client),
    fetchSchedule: (client) => fetchScheduleImpl(client),
    fetchAvailableCourses: (client) => fetchCoursesImpl(client),
    analysisIterations: 100,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  await rm(tempDir, { recursive: true, force: true });
});

describe("计划 CRUD", () => {
  it("创建、列表、读取、重命名、复制、删除", async () => {
    const plan = await createPlan("我的计划");

    const listing = await request("GET", "/api/plans");
    expect(listing.statusCode).toBe(200);
    const listBody = listing.json() as { data: Array<{ id: string }> };
    expect(listBody.data).toHaveLength(1);
    expect(listBody.data[0].id).toBe(plan.id);

    const detail = await request("GET", `/api/plans/${plan.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.name).toBe("我的计划");

    const renamed = await request("PATCH", `/api/plans/${plan.id}`, {
      name: "改名",
    });
    expect(renamed.json().data.name).toBe("改名");

    const copied = await request("POST", `/api/plans/${plan.id}/duplicate`);
    expect(copied.statusCode).toBe(200);
    expect(copied.json().data.id).not.toBe(plan.id);

    const deleted = await request("DELETE", `/api/plans/${plan.id}`);
    expect(deleted.json().data).toEqual({ deleted: true });
    expect(
      (await request("GET", `/api/plans/${plan.id}`)).statusCode,
    ).toBe(404);
  });

  it("计划不存在返回 404", async () => {
    expect(
      (await request("GET", "/api/plans/missing")).statusCode,
    ).toBe(404);
    expect(
      (await request("PATCH", "/api/plans/missing", { name: "x" }))
        .statusCode,
    ).toBe(404);
    expect(
      (await request("DELETE", "/api/plans/missing")).statusCode,
    ).toBe(404);
    expect(
      (await request("POST", "/api/plans/missing/duplicate")).statusCode,
    ).toBe(404);
  });

  it("不同客户端互相隔离", async () => {
    await createPlan("A 的计划", HEADERS_A);
    const listingB = await request("GET", "/api/plans", undefined, HEADERS_B);
    expect(listingB.json().data).toEqual([]);
  });

  it("从课表创建只带入预制课程", async () => {
    const prefab = makeItem("CS101", [], {
      name: "程序设计",
      credit: 4.0,
      course_property: "必修",
      source: "schedule",
      prefab: true,
    });
    const nonPrefab = makeItem("ART200", [], {
      name: "艺术鉴赏",
      credit: 2.0,
      course_property: "选修",
      source: "schedule",
      prefab: false,
    });
    scheduleItemsImpl = async () => [prefab, nonPrefab];

    const response = await request("POST", "/api/plans", {
      name: "新计划",
      from_schedule: true,
    });
    expect(response.statusCode).toBe(200);
    const items = response.json().data.items as PlanItem[];
    expect(items.map((item) => item.course_code)).toEqual(["CS101"]);
    expect(items[0].prefab).toBe(true);
    expect(items[0].course_property).toBe("必修");
  });
});

describe("计划设置", () => {
  it("默认设置返回 12 节作息与基本要求", async () => {
    const response = await request("GET", "/api/plans/settings");
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.periods).toHaveLength(12);
    expect(data).toHaveProperty("stress_weights");
    expect(data).toHaveProperty("sleep_wash_minutes");
    expect(data.campus_transfer_minutes).toBe(30);
    expect(data.required_courses).toContain("英语");
    expect(data.extra_notes).toContain("候选课表");
  });

  it("设置保存往返", async () => {
    const current = (await request("GET", "/api/plans/settings")).json()
      .data as Record<string, unknown>;
    current.sleep_wash_minutes = 480;
    current.nap_sufficient_minutes = 45;

    const saved = await request("PUT", "/api/plans/settings", current);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.sleep_wash_minutes).toBe(480);

    const reloaded = (await request("GET", "/api/plans/settings")).json()
      .data;
    expect(reloaded.nap_sufficient_minutes).toBe(45);
  });
});

describe("计划课程项", () => {
  it("加课、重复、未知、删课与 patch", async () => {
    const plan = await createPlan();
    const item = makeItem("CS101", [], {
      name: "程序设计",
      credit: 4.0,
      capacity: 10,
      remaining: 5,
    });
    resolverImpl = async () => item;

    const added = await request("POST", `/api/plans/${plan.id}/items`, {
      course_code: "CS101",
      seq_code: "01",
    });
    expect(added.statusCode).toBe(200);
    expect(added.json().data.items).toHaveLength(1);

    const duplicate = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "CS101", seq_code: "01" },
    );
    expect(duplicate.statusCode).toBe(409);

    resolverImpl = async () => null;
    const unknown = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "NOPE", seq_code: "00" },
    );
    expect(unknown.statusCode).toBe(422);

    const patched = await request(
      "PATCH",
      `/api/plans/${plan.id}/items/CS101/01`,
      { locked: true, required: true },
    );
    expect(patched.statusCode).toBe(200);
    const target = patched.json().data.items[0] as PlanItem;
    expect(target.locked).toBe(true);
    expect(target.required).toBe(true);

    const prefabPatch = await request(
      "PATCH",
      `/api/plans/${plan.id}/items/CS101/01`,
      { prefab: true },
    );
    expect(prefabPatch.statusCode).toBe(200);
    expect(prefabPatch.json().data.items[0].prefab).toBe(true);

    const emptyPatch = await request(
      "PATCH",
      `/api/plans/${plan.id}/items/CS101/01`,
      {},
    );
    expect(emptyPatch.statusCode).toBe(400);

    const removed = await request(
      "DELETE",
      `/api/plans/${plan.id}/items/CS101/01`,
    );
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.items).toEqual([]);

    const missing = await request(
      "DELETE",
      `/api/plans/${plan.id}/items/CS101/01`,
    );
    expect(missing.statusCode).toBe(404);
  });

  it("不可选课程需要 force", async () => {
    const plan = await createPlan();
    const ineligible = makeItem("FULL01", [], {
      name: "已满课程",
      capacity: 10,
      remaining: 0,
    });
    resolverImpl = async () => ineligible;

    const rejected = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "FULL01", seq_code: "01" },
    );
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().error).toContain("不可选");

    const forced = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "FULL01", seq_code: "01", force: true },
    );
    expect(forced.statusCode).toBe(200);
    const saved = forced.json().data.items[0] as PlanItem;
    expect(saved.forced).toBe(true);
    expect(saved.selectable).toBe(false);
    expect(saved.select_reasons.length).toBeGreaterThan(0);

    resolverImpl = async () => null;
    const unknown = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "NOPE", seq_code: "00", force: true },
    );
    expect(unknown.statusCode).toBe(422);
  });

  it("设置变更后计划详情重算资格（软提示）", async () => {
    const plan = await createPlan();
    const restricted = makeItem("REST01", [], {
      name: "受限课",
      capacity: 10,
      remaining: 5,
      restriction: "仅限计算机科学与技术专业",
    });
    resolverImpl = async () => restricted;

    const added = await request("POST", `/api/plans/${plan.id}/items`, {
      course_code: "REST01",
      seq_code: "01",
    });
    expect(added.statusCode).toBe(200);

    const settingsData = (await request("GET", "/api/plans/settings")).json()
      .data as Record<string, unknown>;
    settingsData.my_major = "数学与应用数学";
    const saved = await request(
      "PUT",
      "/api/plans/settings",
      settingsData,
    );
    expect(saved.statusCode).toBe(200);

    const detail = await request("GET", `/api/plans/${plan.id}`);
    expect(detail.statusCode).toBe(200);
    const savedItem = detail.json().data.items[0] as PlanItem;
    expect(savedItem.selectable).toBe(true);
    expect(
      savedItem.select_reasons.some((reason) =>
        reason.includes("专业限制提示"),
      ),
    ).toBe(true);
  });

  it("强选可撤销并反映到分析概率", async () => {
    const plan = await createPlan();
    const full = makeItem("FULL01", [], {
      name: "已满课程",
      capacity: 10,
      remaining: 0,
    });
    resolverImpl = async () => full;

    const forced = await request(
      "POST",
      `/api/plans/${plan.id}/items`,
      { course_code: "FULL01", seq_code: "01", force: true },
    );
    expect(forced.statusCode).toBe(200);
    expect(forced.json().data.items[0].forced).toBe(true);

    const revoked = await request(
      "PATCH",
      `/api/plans/${plan.id}/items/FULL01/01`,
      { forced: false },
    );
    expect(revoked.statusCode).toBe(200);
    const item = revoked.json().data.items[0] as PlanItem;
    expect(item.forced).toBe(false);
    expect(item.selectable).toBe(false);

    const analysis = await request(
      "GET",
      `/api/plans/${plan.id}/analysis`,
    );
    expect(analysis.statusCode).toBe(200);
    expect(analysis.json().data.items[0].probability).toBe(0.0);
  });

  it("向不存在的计划加课返回 404", async () => {
    resolverImpl = async () => null;
    const response = await request("POST", "/api/plans/missing/items", {
      course_code: "CS101",
      seq_code: "01",
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("ensure-default", () => {
  it("幂等创建当前课表", async () => {
    const course = scheduleCourseSchema.parse({
      course_code: "CS101",
      seq_code: "01",
      name: "程序设计",
      time_slots: [slot(1, 1, 2)],
      week_desc: "1-16周",
    });
    fetchScheduleImpl = async () => [course];

    const first = await request(
      "POST",
      "/api/plans/ensure-default",
      undefined,
      HEADERS_C,
    );
    expect(first.statusCode).toBe(200);
    const body = first.json().data;
    expect(body.created).toBe(true);
    expect(body.plan.name).toBe("当前课表");

    const second = await request(
      "POST",
      "/api/plans/ensure-default",
      undefined,
      HEADERS_C,
    );
    expect(second.statusCode).toBe(200);
    const body2 = second.json().data;
    expect(body2.created).toBe(false);
    expect(body2.plan).toBeNull();

    const listing = await request("GET", "/api/plans", undefined, HEADERS_C);
    expect(listing.json().data).toHaveLength(1);
  });
});

describe("版本历史 API", () => {
  it("列表与回滚，计划详情不含 history", async () => {
    const plan = await createPlan("接口计划");
    await request("PATCH", `/api/plans/${plan.id}`, { name: "改名" });

    const listing = await request(
      "GET",
      `/api/plans/${plan.id}/versions`,
    );
    expect(listing.statusCode).toBe(200);
    const versions = listing.json().data as Array<{
      version_id: string;
      label: string;
    }>;
    expect(versions).toHaveLength(2);
    expect(versions[0].label).toBe("重命名计划：改名");
    expect(versions[0]).not.toHaveProperty("plan");

    const detail = await request("GET", `/api/plans/${plan.id}`);
    expect(detail.json().data).not.toHaveProperty("history");

    const target = versions[versions.length - 1].version_id;
    const restored = await request(
      "POST",
      `/api/plans/${plan.id}/versions/${target}/restore`,
    );
    expect(restored.statusCode).toBe(200);
    const data = restored.json().data;
    expect(data.name).toBe("接口计划");
    expect(data).not.toHaveProperty("history");

    const after = await request(
      "GET",
      `/api/plans/${plan.id}/versions`,
    );
    const afterVersions = after.json().data as Array<{ label: string }>;
    expect(afterVersions).toHaveLength(3);
    expect(afterVersions[0].label.startsWith("回滚到版本")).toBe(true);
  });

  it("缺失计划或版本返回 404", async () => {
    expect(
      (await request("GET", "/api/plans/missing/versions")).statusCode,
    ).toBe(404);
    const plan = await createPlan();
    expect(
      (
        await request(
          "POST",
          `/api/plans/${plan.id}/versions/nope/restore`,
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request(
          "POST",
          "/api/plans/missing/versions/nope/restore",
        )
      ).statusCode,
    ).toBe(404);
  });
});

describe("分析 API", () => {
  it("返回固定结构且可复现", async () => {
    const cid = HEADERS_A["x-client-id"];
    const item = makeItem("CS101", [slot(1, 1, 2)], {
      weeks: [1],
      source: "schedule",
    });
    const plan = await store.createPlan(cid, "API 计划", [item]);

    const response = await request(
      "GET",
      `/api/plans/${plan.id}/analysis`,
    );
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.plan_id).toBe(plan.id);
    expect(data.iterations).toBe(100);
    expect(data.days).toHaveLength(7);
    expect(data.weeks).toHaveLength(1);
    expect(data.days[0].expected_periods).toBe(2.0);

    const again = (
      await request("GET", `/api/plans/${plan.id}/analysis`)
    ).json().data;
    const strip = (value: Record<string, unknown>) => {
      const { generated_at: _ignored, ...rest } = value;
      return rest;
    };
    expect(strip(data)).toEqual(strip(again));
  });

  it("计划不存在返回 404", async () => {
    const response = await request("GET", "/api/plans/missing/analysis");
    expect(response.statusCode).toBe(404);
  });
});

describe("周序列 API", () => {
  async function seedPlan(): Promise<string> {
    const cid = HEADERS_A["x-client-id"];
    const item = makeItem("CS101", [slot(1, 1, 2)], {
      weeks: [1, 2],
      source: "schedule",
    });
    const plan = await store.createPlan(cid, "序列计划", [item]);
    return plan.id;
  }

  it("返回全部 day × period × metric 组合", async () => {
    const planId = await seedPlan();
    const response = await request(
      "GET",
      `/api/plans/${planId}/series`,
    );
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.plan_id).toBe(planId);
    expect(data.weeks).toEqual([1, 2]);
    expect(data.series).toHaveLength(8 * 4 * 3);
  });

  it("支持维度过滤", async () => {
    const planId = await seedPlan();
    const response = await request(
      "GET",
      `/api/plans/${planId}/series?day=1&period=morning&metric=periods`,
    );
    expect(response.statusCode).toBe(200);
    const series = response.json().data.series;
    expect(series).toHaveLength(1);
    expect(series[0].day).toBe("1");
    expect(series[0].period).toBe("morning");
    expect(series[0].metric).toBe("periods");
    expect(series[0].values).toEqual([2, 2]);
  });

  it("未登录返回 401", async () => {
    const planId = await seedPlan();
    loggedIn = false;
    const response = await request(
      "GET",
      `/api/plans/${planId}/series`,
    );
    expect(response.statusCode).toBe(401);
  });

  it("计划不存在返回 404", async () => {
    const response = await request("GET", "/api/plans/missing/series");
    expect(response.statusCode).toBe(404);
  });

  it("非法维度返回 400", async () => {
    const planId = await seedPlan();
    const response = await request(
      "GET",
      `/api/plans/${planId}/series?metric=bogus`,
    );
    expect(response.statusCode).toBe(400);
  });

  it("不写计划", async () => {
    const cid = HEADERS_A["x-client-id"];
    const planId = await seedPlan();
    const before = await store.getPlan(cid, planId);
    await request("GET", `/api/plans/${planId}/series`);
    const after = await store.getPlan(cid, planId);
    expect(after).toEqual(before);
  });
});

describe("工具层端点", () => {
  it("预览端点", async () => {
    const plan = await createPlan();
    resolverImpl = async () => makeItem("B", [slot(1, 2, 2)]);
    const response = await request(
      "POST",
      `/api/plans/${plan.id}/preview`,
      { course_code: "B", seq_code: "01" },
    );
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data).toHaveProperty("selectable");
    expect(data.would_add.course_code).toBe("B");
  });

  it("预览未知课程返回 422", async () => {
    const plan = await createPlan();
    resolverImpl = async () => null;
    const response = await request(
      "POST",
      `/api/plans/${plan.id}/preview`,
      { course_code: "X", seq_code: "00" },
    );
    expect(response.statusCode).toBe(422);
  });

  it("预览缺失计划返回 404", async () => {
    const response = await request(
      "POST",
      "/api/plans/missing/preview",
      { course_code: "B", seq_code: "01" },
    );
    expect(response.statusCode).toBe(404);
  });

  it("批量加课与重复", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(
      new Map([
        ["A/01", makeItem("A", [slot(1, 1, 2)])],
        ["B/01", makeItem("B", [slot(2, 5, 2)])],
      ]),
    );
    const payload = {
      items: [
        { course_code: "A", seq_code: "01" },
        { course_code: "B", seq_code: "01" },
      ],
    };
    const added = await request(
      "POST",
      `/api/plans/${plan.id}/items/batch`,
      payload,
    );
    expect(added.statusCode).toBe(200);
    expect(added.json().data.items).toHaveLength(2);

    const duplicate = await request(
      "POST",
      `/api/plans/${plan.id}/items/batch`,
      { items: [{ course_code: "A", seq_code: "01" }] },
    );
    expect(duplicate.statusCode).toBe(409);
  });

  it("批量未知课程返回 422", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(new Map());
    const response = await request(
      "POST",
      `/api/plans/${plan.id}/items/batch`,
      { items: [{ course_code: "X", seq_code: "00" }] },
    );
    expect(response.statusCode).toBe(422);
  });

  it("批量删课", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(
      new Map([["A/01", makeItem("A", [slot(1, 1, 2)])]]),
    );
    await request("POST", `/api/plans/${plan.id}/items/batch`, {
      items: [{ course_code: "A", seq_code: "01" }],
    });

    const removed = await request(
      "POST",
      `/api/plans/${plan.id}/items/remove-batch`,
      { items: [{ course_code: "A", seq_code: "01" }] },
    );
    expect(removed.statusCode).toBe(200);
    expect(removed.json().data.items).toEqual([]);

    const missing = await request(
      "POST",
      `/api/plans/${plan.id}/items/remove-batch`,
      { items: [{ course_code: "A", seq_code: "01" }] },
    );
    expect(missing.statusCode).toBe(404);
  });

  it("替换端点", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(
      new Map([["A/01", makeItem("A", [slot(1, 1, 2)])]]),
    );
    await request("POST", `/api/plans/${plan.id}/items/batch`, {
      items: [{ course_code: "A", seq_code: "01" }],
    });

    resolverImpl = mappingResolver(
      new Map([["C/01", makeItem("C", [slot(3, 5, 2)])]]),
    );
    const replaced = await request(
      "POST",
      `/api/plans/${plan.id}/items/replace`,
      {
        old_course_code: "A",
        old_seq_code: "01",
        new_course_code: "C",
        new_seq_code: "01",
      },
    );
    expect(replaced.statusCode).toBe(200);
    expect(
      (replaced.json().data.items as PlanItem[]).map(
        (item) => item.course_code,
      ),
    ).toEqual(["C"]);
  });

  it("指标端点与按周过滤", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(
      new Map([["A/01", makeItem("A", [slot(1, 1, 2)], { weeks: [1] })]]),
    );
    await request("POST", `/api/plans/${plan.id}/items/batch`, {
      items: [{ course_code: "A", seq_code: "01" }],
    });

    const response = await request(
      "GET",
      `/api/plans/${plan.id}/metrics`,
    );
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.days).toHaveLength(7);
    expect(data.days[0].occupied_periods).toEqual([1, 2]);
    expect(data.evening_free_weekdays).toContain(1);

    const weekTwo = (
      await request("GET", `/api/plans/${plan.id}/metrics?week=2`)
    ).json().data;
    expect(weekTwo.days[0].occupied_periods).toEqual([]);
  });

  it("指标缺失计划返回 404", async () => {
    const response = await request("GET", "/api/plans/missing/metrics");
    expect(response.statusCode).toBe(404);
  });

  async function optimize(
    planId: string,
    body: Record<string, unknown>,
  ) {
    fetchCoursesImpl = async () => [
      courseInfoSchema.parse({
        course_code: "C1",
        seq_code: "01",
        name: "课程一",
        credit: 2.0,
        time_slots: [slot(1, 1, 2)],
        capacity: 10,
        remaining: 5,
        course_category: "通识",
      }),
      courseInfoSchema.parse({
        course_code: "C2",
        seq_code: "01",
        name: "课程二",
        credit: 2.0,
        time_slots: [slot(2, 5, 2)],
        capacity: 10,
        remaining: 5,
      }),
    ];
    return request("POST", `/api/plans/${planId}/optimize`, body);
  }

  it("优化端点返回候选组合（不写回）", async () => {
    const plan = await createPlan();
    const response = await optimize(plan.id, {
      candidate_limit: 10,
      constraints: {
        max_credit: 2.0,
        preferred_categories: ["通识"],
      },
    });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(
      (data.selected as PlanItem[]).map((item) => item.course_code),
    ).toEqual(["C1"]);
    expect(data.applied).toBe(false);
    expect(
      (data.notes as string[]).some((note) => note.includes("s2")),
    ).toBe(false);
  });

  it("优化 apply 版本化写回计划", async () => {
    const plan = await createPlan();
    const response = await optimize(plan.id, { apply: true });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.applied).toBe(true);
    expect(
      (data.notes as string[]).some((note) => note.includes("版本化写入")),
    ).toBe(true);

    const detail = await request("GET", `/api/plans/${plan.id}`);
    expect(
      (detail.json().data.items as PlanItem[])
        .map((item) => item.course_code)
        .sort(),
    ).toEqual(["C1", "C2"]);
  });

  it("优化保留锁定/必选/强制课程", async () => {
    const plan = await createPlan();
    resolverImpl = mappingResolver(
      new Map([
        ["P1/01", makeItem("P1", [slot(4, 7, 2)], { name: "锁定课" })],
      ]),
    );
    const added = await request(
      "POST",
      `/api/plans/${plan.id}/items/batch`,
      { items: [{ course_code: "P1", seq_code: "01" }] },
    );
    expect(added.statusCode).toBe(200);
    const locked = await request(
      "PATCH",
      `/api/plans/${plan.id}/items/P1/01`,
      { locked: true },
    );
    expect(locked.statusCode).toBe(200);

    const response = await optimize(plan.id, { apply: true });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.applied).toBe(true);
    expect(
      (data.notes as string[]).some((note) => note.includes("保留")),
    ).toBe(true);

    const detail = await request("GET", `/api/plans/${plan.id}`);
    expect(
      (detail.json().data.items as PlanItem[])
        .map((item) => item.course_code)
        .sort(),
    ).toEqual(["C1", "C2", "P1"]);
  });

  it("优化缺失计划返回 404", async () => {
    const response = await optimize("missing", {});
    expect(response.statusCode).toBe(404);
  });
});

describe("一键选课预检端点", () => {
  async function seed(
    planId: string,
    mapping: Map<string, PlanItem>,
    codes: string[],
  ) {
    resolverImpl = mappingResolver(mapping);
    const response = await request(
      "POST",
      `/api/plans/${planId}/items/batch`,
      {
        items: codes.map((code) => ({ course_code: code, seq_code: "01" })),
      },
    );
    expect(response.statusCode).toBe(200);
  }

  it("返回候选/跳过/失败三组", async () => {
    const plan = await createPlan();
    await seed(
      plan.id,
      new Map([
        ["A/01", makeItem("A", [slot(3, 1, 2)])],
        ["B/01", makeItem("B", [slot(4, 1, 2)])],
        ["D/01", makeItem("D", [slot(1, 1, 2)])],
      ]),
      ["A", "B", "D"],
    );
    scheduleItemsImpl = async () => [
      makeItem("A", [slot(2, 5, 2)], { source: "schedule", capacity: 0, remaining: 0 }),
      makeItem("S", [slot(1, 1, 2)], { source: "schedule", capacity: 0, remaining: 0 }),
    ];

    const response = await request(
      "GET",
      `/api/plans/${plan.id}/select-preflight`,
    );
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(
      (data.candidates as Array<{ course_code: string }>).map(
        (item) => item.course_code,
      ),
    ).toEqual(["B"]);
    expect(
      (data.skipped as Array<{ course_code: string }>).map(
        (item) => item.course_code,
      ),
    ).toEqual(["A"]);
    expect(
      (data.failed as Array<{ course_code: string }>).map(
        (item) => item.course_code,
      ),
    ).toEqual(["D"]);
    expect(
      (data.failed[0].reasons as string[]).some((reason) =>
        reason.includes("时间冲突"),
      ),
    ).toBe(true);
  });

  it("未登录返回 401", async () => {
    const plan = await createPlan();
    loggedIn = false;
    const response = await request(
      "GET",
      `/api/plans/${plan.id}/select-preflight`,
    );
    expect(response.statusCode).toBe(401);
    expect(response.json().success).toBe(false);
  });

  it("缺失计划返回 404", async () => {
    const response = await request(
      "GET",
      "/api/plans/missing/select-preflight",
    );
    expect(response.statusCode).toBe(404);
  });

  it("课表获取失败返回 502", async () => {
    const plan = await createPlan();
    scheduleItemsImpl = async () => {
      throw new Error("schedule down");
    };
    const response = await request(
      "GET",
      `/api/plans/${plan.id}/select-preflight`,
    );
    expect(response.statusCode).toBe(502);
    expect(response.json().success).toBe(false);
  });

  it("空计划返回空分组", async () => {
    const plan = await createPlan();
    scheduleItemsImpl = async () => [
      makeItem("A", [slot(1, 1, 2)], {
        source: "schedule",
        capacity: 0,
        remaining: 0,
      }),
    ];
    const response = await request(
      "GET",
      `/api/plans/${plan.id}/select-preflight`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({
      candidates: [],
      skipped: [],
      failed: [],
    });
  });
});
