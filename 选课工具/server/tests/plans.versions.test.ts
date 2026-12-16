import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { planItemSchema, type PlanItem } from "../src/models/schemas.js";
import {
  MAX_VERSIONS,
  PlanNotFoundError,
  PlanStore,
  VersionNotFoundError,
} from "../src/plans/store.js";

let dir: string;
let store: PlanStore;
const cid = "client-version-store";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-plan-versions-"));
  store = new PlanStore({
    baseDir: dir,
    versionLimit: MAX_VERSIONS,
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

async function readStateFile(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(store.statePath(cid), "utf8")) as Record<
    string,
    unknown
  >;
}

async function writeStateFile(payload: unknown): Promise<void> {
  const path = store.statePath(cid);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(payload), "utf8");
}

function versions(planId: string) {
  return store.listVersions(cid, planId);
}

describe("版本记录", () => {
  it("每次变更生成版本", async () => {
    const plan = await store.createPlan(cid, "我的计划");
    const pid = plan.id;

    let list = await versions(pid);
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe("创建计划");
    expect(list[0].source).toBe("manual");
    expect(list[0].item_count).toBe(0);

    await store.addItem(cid, pid, makeItem("A101"));
    await store.patchItem(cid, pid, "A101", "01", { locked: true });
    await store.renamePlan(cid, pid, "新名字");
    await store.removeItem(cid, pid, "A101", "01");

    list = await versions(pid);
    expect(list).toHaveLength(5);
    const labels = list.map((version) => version.label);
    expect(labels[0].startsWith("移除课程")).toBe(true);
    expect(labels.some((label) => label.startsWith("添加课程"))).toBe(true);
    expect(labels.some((label) => label.startsWith("更新课程"))).toBe(true);
    expect(labels.some((label) => label.startsWith("重命名计划"))).toBe(true);
    expect(list.every((version) => version.source === "manual")).toBe(true);

    // 快照保留变更后的完整内容，可用 getVersion 取回。
    const added = list.find((version) =>
      version.label.startsWith("添加课程"),
    )!;
    const detail = await store.getVersion(cid, pid, added.version_id);
    expect(detail.plan.id).toBe(pid);
    expect(detail.plan.items).toHaveLength(1);
    expect(detail.plan.items[0].course_code).toBe("A101");
  });

  it("记录 AI 来源", async () => {
    const plan = await store.createPlan(
      cid,
      "AI 计划",
      [],
      "ai",
      "AI 创建计划",
    );
    await store.addItem(cid, plan.id, makeItem("AI101"), "ai");
    const list = await versions(plan.id);
    expect(list).toHaveLength(2);
    expect(list[0].source).toBe("ai");
    expect(list[1].source).toBe("ai");
  });

  it("批量与替换各生成单个版本", async () => {
    const plan = await store.createPlan(cid, "批量计划", [makeItem("A")]);
    const pid = plan.id;

    await store.addItems(
      cid,
      pid,
      [makeItem("B"), makeItem("C")],
      true,
    );
    let list = await versions(pid);
    expect(list).toHaveLength(2);
    expect(list[0].label).toBe("替换为 2 门课程");
    expect(list[0].item_count).toBe(2);

    await store.removeItems(cid, pid, [
      ["B", "01"],
      ["C", "01"],
    ]);
    list = await versions(pid);
    expect(list).toHaveLength(3);
    expect(list[0].label).toBe("批量移除 2 门课程");
    expect(list[0].item_count).toBe(0);

    const current = await store.getPlan(cid, pid);
    expect(current!.items).toEqual([]);
  });

  it("替换课程保持位置且单版本", async () => {
    const plan = await store.createPlan(cid, "替换计划", [
      makeItem("A"),
      makeItem("B"),
    ]);
    const pid = plan.id;
    await store.replaceItem(cid, pid, "A", "01", makeItem("C"));
    const list = await versions(pid);
    expect(list).toHaveLength(2);
    expect(list[0].label.startsWith("替换课程")).toBe(true);
    const updated = await store.getPlan(cid, pid);
    expect(updated!.items.map((item) => item.course_code)).toEqual(["C", "B"]);
  });
});

describe("版本上限", () => {
  it("裁剪到最大版本数", async () => {
    const plan = await store.createPlan(cid, "上限计划");
    const pid = plan.id;
    for (let index = 0; index < 60; index += 1) {
      await store.renamePlan(cid, pid, `n${index}`);
    }

    const list = await versions(pid);
    expect(list).toHaveLength(store.maxVersions());
    expect(store.maxVersions()).toBe(MAX_VERSIONS);
    // 61 条版本裁掉最早 11 条：最早保留的是第 10 次重命名（n10）。
    expect(list.at(-1)!.label).toBe("重命名计划：n10");
    expect(list[0].label).toBe("重命名计划：n59");
    expect((await store.getPlan(cid, pid))!.name).toBe("n59");
  });
});

describe("版本回滚", () => {
  it("回滚生成新版本", async () => {
    const plan = await store.createPlan(cid, "恢复计划");
    const pid = plan.id;
    await store.addItem(cid, pid, makeItem("A"));
    await store.addItem(cid, pid, makeItem("B"));

    let list = await versions(pid);
    const target = list.find(
      (version) =>
        version.label.startsWith("添加课程") && version.item_count === 1,
    )!;

    const restored = await store.restoreVersion(cid, pid, target.version_id);
    expect(restored.name).toBe("恢复计划");
    expect(restored.items.map((item) => item.course_code)).toEqual(["A"]);

    list = await versions(pid);
    expect(list).toHaveLength(4);
    expect(list[0].label.startsWith("回滚到版本")).toBe(true);
    expect(list[0].source).toBe("manual");
    expect(list[0].item_count).toBe(1);
  });

  it("回滚可标记 AI 来源", async () => {
    const plan = await store.createPlan(cid, "AI 恢复");
    const pid = plan.id;
    const first = (await versions(pid))[0];
    await store.renamePlan(cid, pid, "改名");
    await store.restoreVersion(cid, pid, first.version_id, "ai", "AI 回滚");
    const list = await versions(pid);
    expect(list[0].source).toBe("ai");
    expect(list[0].label).toBe("AI 回滚");
  });

  it("计划或版本不存在", async () => {
    const plan = await store.createPlan(cid, "计划");
    await expect(store.listVersions(cid, "missing")).rejects.toBeInstanceOf(
      PlanNotFoundError,
    );
    await expect(
      store.restoreVersion(cid, "missing", "v"),
    ).rejects.toBeInstanceOf(PlanNotFoundError);
    await expect(
      store.restoreVersion(cid, plan.id, "missing"),
    ).rejects.toBeInstanceOf(VersionNotFoundError);
  });
});

describe("版本韧性", () => {
  it("损坏历史不影响计划主体", async () => {
    const plan = await store.createPlan(cid, "健壮计划", [makeItem("A")]);
    const pid = plan.id;

    const payload = await readStateFile();
    payload.history = { [pid]: [{ version_id: 123, broken: true }] };
    await writeStateFile(payload);

    const current = await store.getPlan(cid, pid);
    expect(current).not.toBeNull();
    expect(current!.items).toHaveLength(1);
    expect(await versions(pid)).toEqual([]);

    // 损坏历史被忽略后，新变更仍能正常记录。
    await store.addItem(cid, pid, makeItem("B"));
    const list = await versions(pid);
    expect(list).toHaveLength(1);
    expect(list[0].label.startsWith("添加课程")).toBe(true);
  });

  it("历史不是对象时忽略", async () => {
    const plan = await store.createPlan(cid, "健壮计划二");
    const payload = await readStateFile();
    payload.history = "not-an-object";
    await writeStateFile(payload);

    expect(await store.getPlan(cid, plan.id)).not.toBeNull();
    expect(await versions(plan.id)).toEqual([]);
  });

  it("并发变更被串行化", async () => {
    const plan = await store.createPlan(cid, "并发计划");
    const pid = plan.id;

    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        store.addItem(cid, pid, makeItem(`C${String(index).padStart(3, "0")}`)),
      ),
    );

    const current = await store.getPlan(cid, pid);
    expect(current!.items).toHaveLength(10);
    const list = await versions(pid);
    expect(list).toHaveLength(11);
    expect(new Set(list.map((version) => version.version_id)).size).toBe(11);
  });
});
