import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { planItemSchema, type PlanItem } from "../src/models/schemas.js";
import {
  ConstantLoginRequiredError,
  ConstantManager,
  ConstantScheduleError,
} from "../src/plans/constant.js";
import { PlanStore } from "../src/plans/store.js";

let dir: string;
let store: PlanStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-plan-constant-"));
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
  code = "CS101",
  seq = "01",
  overrides: Record<string, unknown> = {},
): PlanItem {
  return planItemSchema.parse({
    course_code: code,
    seq_code: seq,
    name: `课程${code}`,
    credit: 3.0,
    source: "schedule",
    ...overrides,
  });
}

function managerWith(items: PlanItem[]): ConstantManager {
  return new ConstantManager({
    store,
    scheduleItems: async () => items,
  });
}

describe("恒定课表生命周期", () => {
  it("未登录时拒绝建立与同步", async () => {
    const manager = managerWith([makeItem()]);
    await expect(manager.bootstrap("c1", null)).rejects.toBeInstanceOf(
      ConstantLoginRequiredError,
    );
    await expect(manager.sync("c1", null)).rejects.toBeInstanceOf(
      ConstantLoginRequiredError,
    );
  });

  it("以教务课表建立恒定课表并幂等", async () => {
    const manager = managerWith([makeItem("CS101", "01")]);
    const first = await manager.bootstrap("c1", {});
    expect(first.created).toBe(true);
    expect(first.plan!.name).toBe("恒定课表");
    expect(first.plan!.items[0].constant).toBe(true);

    const second = await manager.bootstrap("c1", {});
    expect(second.created).toBe(false);
    expect(second.plan!.id).toBe(first.plan!.id);
    expect(second.plan!.items).toHaveLength(1);
  });

  it("教务课表为空时不创建空表", async () => {
    const manager = managerWith([]);
    const result = await manager.bootstrap("c1", {});
    expect(result.created).toBe(false);
    expect(result.plan).toBeNull();
    expect(await store.getConstantPlan("c1")).toBeNull();
  });

  it("空恒定课表在再次建立时被填充而不是新建", async () => {
    await store.createConstantPlan("c1", [makeItem("CS101", "01")]);
    const before = await store.getConstantPlan("c1");
    await store.removeConstantCourses("c1", [["CS101", "01"]]);
    expect((await store.getConstantPlan("c1"))!.items).toHaveLength(0);

    const manager = managerWith([makeItem("ART200", "02")]);
    const result = await manager.bootstrap("c1", {});
    expect(result.created).toBe(false);
    expect(result.plan!.id).toBe(before!.id);
    expect(result.plan!.items.map((item) => item.course_code)).toEqual([
      "ART200",
    ]);
    expect(result.plan!.items[0].constant).toBe(true);
  });

  it("状态返回缺失课程，忽略后本会话不再标记需要更新", async () => {
    await store.createConstantPlan("c1", [
      makeItem("CS101", "01"),
      makeItem("ART200", "02"),
    ]);
    const manager = managerWith([makeItem("CS101", "01")]);

    const status = await manager.status("c1", {});
    expect(status.exists).toBe(true);
    expect(status.schedule_available).toBe(true);
    expect(status.missing_from_schedule).toEqual([
      { course_code: "ART200", seq_code: "02", name: "课程ART200" },
    ]);
    expect(status.dismissed).toBe(false);

    manager.dismissUpdate("c1");
    expect((await manager.status("c1", {})).dismissed).toBe(true);
    // 已缺失课程不变，但本会话不再询问。
    expect(manager.isUpdateDismissed("c1")).toBe(true);
  });

  it("空表状态提示建立，拒绝后本会话不再提示", async () => {
    const manager = managerWith([makeItem()]);
    const first = await manager.status("c1", {});
    expect(first.exists).toBe(false);
    expect(first.needs_bootstrap).toBe(true);
    expect(first.schedule_available).toBe(true);

    manager.dismissBootstrap("c1");
    const second = await manager.status("c1", {});
    expect(second.needs_bootstrap).toBe(false);
    expect(second.dismissed).toBe(false);

    const anonymous = await manager.status("c1", null);
    expect(anonymous.schedule_available).toBe(false);
    expect(anonymous.needs_bootstrap).toBe(false);
  });

  it("只减不增同步移除缺失课程并保留其余课程", async () => {
    await store.createConstantPlan("c1", [
      makeItem("CS101", "01"),
      makeItem("ART200", "02"),
    ]);
    const manager = managerWith([makeItem("CS101", "01")]);

    const result = await manager.sync("c1", {});
    expect(result.removed).toEqual([
      { course_code: "ART200", seq_code: "02", name: "课程ART200" },
    ]);
    expect(result.plan!.items.map((item) => item.course_code)).toEqual([
      "CS101",
    ]);
  });

  it("同步不会新增课程", async () => {
    await store.createConstantPlan("c1", [makeItem("CS101", "01")]);
    const manager = managerWith([
      makeItem("CS101", "01"),
      makeItem("NEW200", "03"),
    ]);

    const result = await manager.sync("c1", {});
    expect(result.removed).toEqual([]);
    expect(result.plan!.items.map((item) => item.course_code)).toEqual([
      "CS101",
    ]);
  });

  it("教务抓取失败时同步报错且不写数据", async () => {
    await store.createConstantPlan("c1", [makeItem("CS101", "01")]);
    const manager = new ConstantManager({
      store,
      scheduleItems: async () => {
        throw new Error("network down");
      },
    });

    await expect(manager.sync("c1", {})).rejects.toBeInstanceOf(
      ConstantScheduleError,
    );
    const plan = await store.getConstantPlan("c1");
    expect(plan!.items).toHaveLength(1);

    const status = await manager.status("c1", {});
    expect(status.schedule_available).toBe(false);
    expect(status.missing_from_schedule).toEqual([]);
  });

  it("会话语义按进程重置", async () => {
    const manager = managerWith([makeItem()]);
    manager.dismissUpdate("c1");
    expect(manager.isUpdateDismissed("c1")).toBe(true);

    const restarted = managerWith([makeItem()]);
    expect(restarted.isUpdateDismissed("c1")).toBe(false);
    expect(restarted.isBootstrapDismissed("c1")).toBe(false);
  });
});
