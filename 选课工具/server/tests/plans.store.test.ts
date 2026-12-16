import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  planItemSchema,
  scheduleCourseSchema,
  timeSlotSchema,
  type PlanItem,
  type ScheduleCourse,
} from "../src/models/schemas.js";
import {
  DuplicateItemError,
  ItemNotFoundError,
  PlanNotFoundError,
  PlanStore,
  defaultPlanSettings,
} from "../src/plans/store.js";
import { parseWeeks } from "../src/plans/weeks.js";

let dir: string;
let store: PlanStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-plan-store-"));
  store = new PlanStore({
    baseDir: dir,
    versionLimit: 50,
    logger: { warn() {} },
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeItem(
  code = "MATH101",
  seq = "01",
  overrides: Record<string, unknown> = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: seq,
    name: `课程${code}`,
    credit: 3.0,
    source: "catalog",
    ...overrides,
  });
}

async function writeStateFile(clientId: string, payload: unknown): Promise<void> {
  const path = store.statePath(clientId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(payload), "utf8");
}

async function readStateFile(clientId: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(store.statePath(clientId), "utf8")) as Record<
    string,
    unknown
  >;
}

function makeScheduleCourse(
  overrides: Record<string, unknown> = {},
): ScheduleCourse {
  return scheduleCourseSchema.parse({
    course_code: "CS101",
    seq_code: "01",
    name: "程序设计",
    teachers: ["张三"],
    credit: 4.0,
    course_property: "",
    time_slots: [
      timeSlotSchema.parse({ weekday: 1, start_period: 1, duration: 2 }),
    ],
    week_desc: "1-16周",
    ...overrides,
  });
}

/** 测试用的 ScheduleCourse → PlanItem 转换（真实实现在 s6 的 courseResolver）。 */
function scheduleCourseToItem(course: ScheduleCourse): PlanItem {
  const [weeks] = parseWeeks(course.week_desc);
  return planItemSchema.parse({
    course_code: course.course_code,
    seq_code: course.seq_code,
    name: course.name,
    teachers: course.teachers,
    credit: course.credit,
    time_slots: course.time_slots,
    campus: course.campus,
    classroom: course.classroom,
    course_property: course.course_property,
    week_desc: course.week_desc,
    weeks,
    capacity: 0,
    enrolled: 0,
    remaining: 0,
    source: "schedule",
    prefab: (course.course_property ?? "").includes("必修"),
  });
}

describe("计划 CRUD", () => {
  it("创建、列表、读取、重命名、复制、删除", async () => {
    const cid = "client-test-0001";
    const plan = await store.createPlan(cid, "我的计划");
    expect(plan.id).toBeTruthy();
    expect(plan.name).toBe("我的计划");

    const summaries = await store.listPlans(cid);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].id).toBe(plan.id);

    const got = await store.getPlan(cid, plan.id);
    expect(got).not.toBeNull();

    const renamed = await store.renamePlan(cid, plan.id, "新名字");
    expect(renamed).not.toBeNull();
    expect(renamed!.name).toBe("新名字");

    const copied = await store.duplicatePlan(cid, plan.id);
    expect(copied).not.toBeNull();
    expect(copied!.id).not.toBe(plan.id);
    expect(copied!.name).toBe("新名字 副本");

    expect(await store.deletePlan(cid, plan.id)).toBe(true);
    expect(await store.getPlan(cid, plan.id)).toBeNull();
    expect(await store.deletePlan(cid, plan.id)).toBe(false);

    expect(await store.renamePlan(cid, plan.id, "x")).toBeNull();
    expect(await store.duplicatePlan(cid, plan.id)).toBeNull();
  });

  it("加课、删课与 patch", async () => {
    const cid = "client-test-0002";
    const plan = await store.createPlan(cid, "计划");
    const item = makeItem();

    const updated = await store.addItem(cid, plan.id, item);
    expect(updated.items).toHaveLength(1);

    await expect(store.addItem(cid, plan.id, makeItem())).rejects.toBeInstanceOf(
      DuplicateItemError,
    );

    const patched = await store.patchItem(cid, plan.id, "MATH101", "01", {
      locked: true,
      required: true,
      prefab: true,
    });
    expect(patched.items[0].locked).toBe(true);
    expect(patched.items[0].required).toBe(true);
    expect(patched.items[0].prefab).toBe(true);

    const unpatched = await store.patchItem(cid, plan.id, "MATH101", "01", {
      prefab: false,
    });
    expect(unpatched.items[0].prefab).toBe(false);

    const removed = await store.removeItem(cid, plan.id, "MATH101", "01");
    expect(removed.items).toEqual([]);

    await expect(
      store.removeItem(cid, plan.id, "MATH101", "01"),
    ).rejects.toBeInstanceOf(ItemNotFoundError);

    await expect(
      store.addItem(cid, "missing", makeItem()),
    ).rejects.toBeInstanceOf(PlanNotFoundError);
  });

  it("复制计划会深拷贝课程项", async () => {
    const cid = "client-test-0003";
    const plan = await store.createPlan(cid, "计划", [makeItem()]);
    const copied = await store.duplicatePlan(cid, plan.id);
    expect(copied).not.toBeNull();
    expect(copied!.items).toHaveLength(1);
    // 深拷贝：修改副本不影响原计划。
    copied!.items[0].locked = true;
    const original = await store.getPlan(cid, plan.id);
    expect(original!.items[0].locked).toBe(false);
  });
});

describe("存储", () => {
  it("文件名哈希、原子写、JSON 字段对齐", async () => {
    const cid = "client-test-0004";
    await store.createPlan(cid, "计划");

    const files = await readdir(dir);
    const jsonFiles = files.filter((name) => name.endsWith(".json"));
    expect(jsonFiles).toHaveLength(1);
    expect(jsonFiles[0].replace(/\.json$/, "")).toHaveLength(32);
    expect(jsonFiles[0]).not.toContain(cid);

    // 没有残留临时文件。
    expect(files.filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const payload = await readStateFile(cid);
    expect(Object.keys(payload).sort()).toEqual([
      "history",
      "plans",
      "settings",
    ]);
    const plans = payload.plans as Array<Record<string, unknown>>;
    expect(plans).toHaveLength(1);
    expect(Object.keys(plans[0]).sort()).toEqual([
      "created_at",
      "id",
      "items",
      "name",
      "updated_at",
    ]);

    const settings = payload.settings as Record<string, unknown>;
    expect(Object.keys(settings)).toHaveLength(16);

    await store.addItem(cid, plans[0].id as string, makeItem());
    const after = await readStateFile(cid);
    const items = (after.plans as Array<Record<string, unknown>>)[0]
      .items as Array<Record<string, unknown>>;
    expect(Object.keys(items[0])).toHaveLength(27);
    for (const key of [
      "course_code",
      "seq_code",
      "name",
      "teachers",
      "credit",
      "time_slots",
      "campus",
      "classroom",
      "department",
      "course_category",
      "course_category2",
      "course_property",
      "restriction",
      "selection_mode",
      "week_desc",
      "weeks",
      "capacity",
      "enrolled",
      "remaining",
      "locked",
      "required",
      "source",
      "snapshot_at",
      "selectable",
      "select_reasons",
      "forced",
      "prefab",
    ]) {
      expect(items[0]).toHaveProperty(key);
    }
  });

  it("损坏文件隔离并可恢复", async () => {
    const cid = "client-test-0005";
    const path = store.statePath(cid);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ this is not json", "utf8");

    expect(await store.listPlans(cid)).toEqual([]);
    expect(existsSync(store.statePath(cid))).toBe(false);
    const corrupt = (await readdir(dir)).filter((name) =>
      name.includes(".corrupt-"),
    );
    expect(corrupt).toHaveLength(1);

    // 损坏恢复后仍可正常写入。
    await store.createPlan(cid, "恢复后的计划");
    expect(await store.listPlans(cid)).toHaveLength(1);
  });

  it("不同客户端互相隔离", async () => {
    const cidA = "client-aaaa-0001";
    const cidB = "client-bbbb-0002";
    const planA = await store.createPlan(cidA, "A 的计划");

    expect(await store.listPlans(cidB)).toEqual([]);
    expect(await store.getPlan(cidB, planA.id)).toBeNull();
    expect(await store.listPlans(cidA)).toHaveLength(1);
  });

  it("并发写入不丢数据", async () => {
    const cid = "client-test-0006";
    await Promise.all([
      store.createPlan(cid, "计划一"),
      store.createPlan(cid, "计划二"),
    ]);
    const names = (await store.listPlans(cid)).map((plan) => plan.name).sort();
    expect(names).toEqual(["计划一", "计划二"]);
  });
});

describe("设置", () => {
  it("默认设置包含 12 节作息", async () => {
    const cid = "client-test-0007";
    const value = await store.getSettings(cid);
    expect(value.periods).toHaveLength(12);
    expect(value.periods.map((period) => period.period)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(value.periods[0].start).toBe("08:15");
    expect(value.periods[0].end).toBe("09:00");
    expect(value.periods[11].start).toBe("21:10");
    expect(value.periods[11].end).toBe("21:55");
  });

  it("默认设置包含基本要求", async () => {
    const cid = "client-test-0007b";
    const value = await store.getSettings(cid);
    expect(value.campus_transfer_minutes).toBe(30);
    expect(value.campus).toBe("");
    expect(value.expected_credits).toBe(0);
    expect(value.expected_course_count).toBe(0);
    expect(value.required_courses).toContain("英语");
    expect(value.required_courses).toContain("体育");
    expect(value.preferred_tags).toContain("有趣");
    expect(value.avoid_tags).toContain("早八");
    expect(value.extra_notes).toContain("候选课表");
    expect(value.extra_notes).toContain("临时展示课表");
    expect(value.extra_notes).toContain("分析所有尽可能符合条件的课程");
  });

  it("旧设置 JSON 由默认值补齐", async () => {
    const cid = "client-test-0007c";
    await writeStateFile(cid, {
      settings: {
        periods: [],
        sleep_wash_minutes: 480,
        nap_sufficient_minutes: 45,
        my_major: "计算机科学与技术",
        my_grade: "2024",
      },
      plans: [],
    });
    const value = await store.getSettings(cid);
    // 旧字段保留，新字段由默认值补齐。
    expect(value.sleep_wash_minutes).toBe(480);
    expect(value.nap_sufficient_minutes).toBe(45);
    expect(value.my_major).toBe("计算机科学与技术");
    expect(value.periods).toHaveLength(12);
    expect(value.campus_transfer_minutes).toBe(30);
    expect(value.required_courses).toContain("英语");
    expect(value.extra_notes).toContain("候选课表");
  });

  it("显式空的新字段会被保留", async () => {
    const cid = "client-test-0007d";
    const value = await store.getSettings(cid);
    const updated = {
      ...value,
      extra_notes: "",
      required_courses: [],
      campus: "江安",
    };
    const saved = await store.saveSettings(cid, updated);
    expect(saved.extra_notes).toBe("");
    expect(saved.required_courses).toEqual([]);
    expect(saved.campus).toBe("江安");
    const reloaded = await store.getSettings(cid);
    expect(reloaded.extra_notes).toBe("");
    expect(reloaded.required_courses).toEqual([]);
  });

  it("设置保存往返", async () => {
    const cid = "client-test-0008";
    const value = await store.getSettings(cid);
    const saved = await store.saveSettings(cid, {
      ...value,
      sleep_wash_minutes: 480,
    });
    expect(saved.sleep_wash_minutes).toBe(480);
    const reloaded = await store.getSettings(cid);
    expect(reloaded.sleep_wash_minutes).toBe(480);
  });
});

describe("旧格式完整状态读取", () => {
  it("读取旧 JSON 成功且字段保持", async () => {
    const cid = "client-legacy-0001";
    await writeStateFile(cid, {
      settings: {
        periods: [],
        sleep_wash_minutes: 480,
        nap_sufficient_minutes: 45,
        my_major: "计算机科学与技术",
        my_grade: "2024",
      },
      plans: [
        {
          id: "legacy-plan",
          name: "旧计划",
          items: [
            {
              course_code: "OLD101",
              seq_code: "01",
              name: "旧课程",
              teachers: ["李四"],
              credit: 3.5,
              time_slots: [{ weekday: 1, start_period: 1, duration: 2 }],
              weeks: [1, 2, 3],
              capacity: 10,
              enrolled: 3,
              remaining: 7,
              source: "catalog",
            },
          ],
          created_at: "2024-01-01T00:00:00+00:00",
          updated_at: "2024-01-02T00:00:00+00:00",
        },
      ],
    });

    const settings = await store.getSettings(cid);
    expect(settings.sleep_wash_minutes).toBe(480);
    expect(settings.my_major).toBe("计算机科学与技术");
    expect(settings.periods).toHaveLength(12);

    const plan = await store.getPlan(cid, "legacy-plan");
    expect(plan).not.toBeNull();
    expect(plan!.name).toBe("旧计划");
    expect(plan!.items).toHaveLength(1);
    expect(plan!.items[0].name).toBe("旧课程");
    expect(plan!.items[0].weeks).toEqual([1, 2, 3]);
    expect(plan!.items[0].capacity).toBe(10);
    expect(plan!.items[0].remaining).toBe(7);
    expect(plan!.items[0].credit).toBe(3.5);

    const summaries = await store.listPlans(cid);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].total_credit).toBe(3.5);

    // 变更后重新落盘：旧字段值保持不变，缺失字段补默认值。
    await store.renamePlan(cid, "legacy-plan", "改名后的旧计划");
    const planAfter = await store.getPlan(cid, "legacy-plan");
    expect(planAfter!.items[0].name).toBe("旧课程");
    expect(planAfter!.items[0].remaining).toBe(7);
  });
});

describe("默认计划预置", () => {
  it("只创建一次且幂等", async () => {
    const cid = "client-test-0009";
    const fakeClient = {};
    const deps = {
      fetchSchedule: async () => [makeScheduleCourse()],
      scheduleCourseToItem,
    };

    const [created, plan] = await store.ensureDefaultPlan(
      cid,
      fakeClient,
      deps,
    );
    expect(created).toBe(true);
    expect(plan).not.toBeNull();
    expect(plan!.name).toBe("当前课表");
    expect(plan!.items[0].source).toBe("schedule");
    expect(plan!.items[0].capacity).toBe(0);
    expect(plan!.items[0].weeks).toEqual(
      Array.from({ length: 16 }, (_, index) => index + 1),
    );

    const [createdAgain, planAgain] = await store.ensureDefaultPlan(
      cid,
      fakeClient,
      deps,
    );
    expect(createdAgain).toBe(false);
    expect(planAgain).toBeNull();
    expect(await store.listPlans(cid)).toHaveLength(1);
  });

  it("当前课表保留全部并标记必修为预制", async () => {
    const cid = "client-test-0009b";
    const required = makeScheduleCourse({ course_property: "必修" });
    const elective = scheduleCourseSchema.parse({
      course_code: "ART200",
      seq_code: "02",
      name: "艺术鉴赏",
      credit: 2.0,
      course_property: "选修",
      time_slots: [
        timeSlotSchema.parse({ weekday: 2, start_period: 3, duration: 2 }),
      ],
      week_desc: "1-16周",
    });
    const [created, plan] = await store.ensureDefaultPlan(cid, {}, {
      fetchSchedule: async () => [required, elective],
      scheduleCourseToItem,
    });

    expect(created).toBe(true);
    expect(plan!.items).toHaveLength(2);
    const byCode = new Map(plan!.items.map((item) => [item.course_code, item]));
    expect(byCode.get("CS101")!.prefab).toBe(true);
    expect(byCode.get("CS101")!.course_property).toBe("必修");
    expect(byCode.get("ART200")!.prefab).toBe(false);
    expect(byCode.get("ART200")!.course_property).toBe("选修");
  });

  it("空课表不写空计划", async () => {
    const cid = "client-test-0010";
    const [created, plan] = await store.ensureDefaultPlan(cid, {}, {
      fetchSchedule: async () => [],
      scheduleCourseToItem,
    });
    expect(created).toBe(false);
    expect(plan).toBeNull();
    expect(await store.listPlans(cid)).toEqual([]);
  });

  it("未登录返回未创建", async () => {
    const cid = "client-test-0011";
    const [created, plan] = await store.ensureDefaultPlan(cid, null);
    expect(created).toBe(false);
    expect(plan).toBeNull();
    expect(await store.listPlans(cid)).toEqual([]);
  });
});

describe("默认设置构造", () => {
  it("defaultPlanSettings 与配置一致", () => {
    const value = defaultPlanSettings();
    expect(value.periods).toHaveLength(12);
    expect(value.required_courses).toContain("英语");
    expect(value.campus_transfer_minutes).toBe(30);
  });
});
