import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  COURSE_CACHE_VERSION,
  CourseCache,
} from "../src/cache/cacheManager.js";
import type { CourseInfo } from "../src/models/schemas.js";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-course-cache-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function course(
  overrides: Partial<CourseInfo> & Pick<CourseInfo, "course_code" | "seq_code" | "name">,
): CourseInfo {
  return {
    teachers: [],
    credit: 0,
    exam_type: "",
    department: "",
    department_code: "",
    course_category: "",
    course_category_code: "",
    course_category2: "",
    course_category2_code: "",
    selection_mode: "",
    restriction: "",
    time_slots: [],
    campus: "",
    classroom: "",
    capacity: 0,
    enrolled: 0,
    remaining: 0,
    week_desc: "",
    selection_probability: 0,
    matched_fields: [],
    ...overrides,
  };
}

describe("CourseCache", () => {
  it("写入与读取保持旧版 JSON 结构", async () => {
    const cache = new CourseCache({ dir: tempDir });
    const courses = [
      course({
        course_code: "C1",
        seq_code: "01",
        name: "数据结构",
        teachers: ["张三"],
        capacity: 100,
        remaining: 20,
      }),
    ];

    await cache.set("free", courses);
    const path = join(tempDir, "free.json");
    const raw = JSON.parse(await readFile(path, "utf8")) as {
      version: number;
      cachedAt: number;
      expiresAt: number;
      count: number;
      courses: CourseInfo[];
    };
    expect(raw.version).toBe(COURSE_CACHE_VERSION);
    expect(raw.count).toBe(1);
    expect(raw.expiresAt - raw.cachedAt).toBe(3 * 24 * 60 * 60);
    expect(raw.courses[0]).toMatchObject({
      course_code: "C1",
      name: "数据结构",
      teachers: ["张三"],
    });

    const loaded = await cache.get("free");
    expect(loaded).toHaveLength(1);
    expect(loaded![0]!.course_code).toBe("C1");
  });

  it("持久化并恢复 planCode，旧文件缺字段仍可读", async () => {
    const cache = new CourseCache({ dir: tempDir });
    const courses = [
      course({ course_code: "C1", seq_code: "01", name: "数据结构" }),
    ];

    await cache.set("free", courses, "2026-2027-2-1");
    const raw = JSON.parse(await readFile(join(tempDir, "free.json"), "utf8")) as {
      planCode?: string;
    };
    expect(raw.planCode).toBe("2026-2027-2-1");
    expect(await cache.getPlanCode("free")).toBe("2026-2027-2-1");
    expect(await cache.get("free")).toHaveLength(1);

    // 旧缓存没有 planCode：课程仍可读、学期返回 null，且文件不被删除。
    await cache.set("plan", courses);
    const oldPath = join(tempDir, "plan.json");
    const oldRaw = JSON.parse(await readFile(oldPath, "utf8")) as Record<string, unknown>;
    expect(oldRaw.planCode).toBeUndefined();
    expect(await cache.get("plan")).toHaveLength(1);
    expect(await cache.getPlanCode("plan")).toBeNull();
    await expect(stat(oldPath)).resolves.toBeTruthy();
  });

  it("过期或版本不符时不返回 planCode 也不删除旧缓存", async () => {
    let now = 1_000_000;
    const cache = new CourseCache({
      dir: tempDir,
      ttlSeconds: 10,
      now: () => now,
    });
    const path = join(tempDir, "free.json");
    await cache.set("free", [], "2026-2027-2-1");
    expect(await cache.getPlanCode("free")).toBe("2026-2027-2-1");

    now += 11_000;
    expect(await cache.getPlanCode("free")).toBeNull();
    await expect(stat(path)).resolves.toBeTruthy();

    await writeFile(
      path,
      JSON.stringify({
        version: 99,
        cachedAt: now / 1000,
        expiresAt: now / 1000 + 100,
        count: 0,
        courses: [],
        planCode: "2026-2027-2-1",
      }),
      "utf8",
    );
    expect(await cache.getPlanCode("free")).toBeNull();
    await expect(stat(path)).resolves.toBeTruthy();
  });

  it("过期缓存自动删除并返回 null", async () => {
    let now = 1_000_000;
    const cache = new CourseCache({
      dir: tempDir,
      ttlSeconds: 10,
      now: () => now,
    });
    await cache.set("free", [
      course({ course_code: "C1", seq_code: "01", name: "A" }),
    ]);

    now += 11_000;
    expect(await cache.get("free")).toBeNull();
    await expect(stat(join(tempDir, "free.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("版本不符或损坏文件被删除", async () => {
    const cache = new CourseCache({ dir: tempDir });
    const versionPath = join(tempDir, "free.json");
    await writeFile(
      versionPath,
      JSON.stringify({
        version: 99,
        cachedAt: Date.now() / 1000,
        expiresAt: Date.now() / 1000 + 100,
        count: 0,
        courses: [],
      }),
      "utf8",
    );
    expect(await cache.get("free")).toBeNull();
    await expect(stat(versionPath)).rejects.toMatchObject({ code: "ENOENT" });

    const corruptPath = join(tempDir, "plan.json");
    await writeFile(corruptPath, "{not-json", "utf8");
    expect(await cache.get("plan")).toBeNull();
    await expect(stat(corruptPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("delete 按模式与全部清理并返回文件数", async () => {
    const cache = new CourseCache({ dir: tempDir });
    await cache.set("free", []);
    await cache.set("plan", []);
    await cache.set("depart", []);

    expect(await cache.delete("free")).toBe(1);
    expect(await cache.get("free")).toBeNull();
    expect(await cache.delete("free")).toBe(0);

    expect(await cache.delete()).toBe(2);
    expect(await cache.allInfo()).toEqual([]);
  });

  it("余量补丁只更新匹配条目与变化的 enrolled", async () => {
    const cache = new CourseCache({ dir: tempDir });
    await cache.set("free", [
      course({ course_code: "C1", seq_code: "01", name: "A", enrolled: 1 }),
      course({ course_code: "C2", seq_code: "02", name: "B", enrolled: 2 }),
    ]);
    await cache.set("plan", [
      course({ course_code: "C1", seq_code: "01", name: "A", enrolled: 1 }),
    ]);

    const updated = await cache.updateEnrollments([
      { course_code: "C1", seq_code: "01", enrolled: 10 },
      { course_code: "C2", seq_code: "02", enrolled: 2 },
      { course_code: "C3", seq_code: "03", enrolled: 5 },
      { course_code: "C1", seq_code: "01" },
    ]);
    // free 中的 C1 与 plan 中的 C1 各变化 1 次，C2 未变化。
    expect(updated).toBe(2);

    const free = await cache.get("free");
    expect(free![0]!.enrolled).toBe(10);
    expect(free![1]!.enrolled).toBe(2);
    const plan = await cache.get("plan");
    expect(plan![0]!.enrolled).toBe(10);

    expect(
      await cache.updateEnrollments([
        { course_code: "C1", seq_code: "01", enrolled: 10 },
      ]),
    ).toBe(0);
  });

  it("info/allInfo 返回毫秒时间戳与过期标记", async () => {
    let now = 1_000_000_000;
    const cache = new CourseCache({
      dir: tempDir,
      ttlSeconds: 100,
      now: () => now,
    });
    await cache.set("free", [
      course({ course_code: "C1", seq_code: "01", name: "A" }),
    ]);
    await cache.set("plan", []);

    const info = await cache.info("free");
    expect(info.exists).toBe(true);
    expect(info.mode).toBe("free");
    expect(info.courseCount).toBe(1);
    expect(info.cachedAt).toBe(1_000_000_000);
    expect(info.expiresAt).toBe(1_000_100_000);
    expect(info.ttlRemaining).toBe(100 * 1000);
    expect(info.expired).toBe(false);
    expect(info.fileSize).toBeGreaterThan(0);

    now += 101_000;
    const expired = await cache.info("free");
    expect(expired.expired).toBe(true);

    const missing = await cache.info("school");
    expect(missing).toEqual({ exists: false, mode: "school" });

    const all = await cache.allInfo();
    expect(all.map((item) => item.mode)).toEqual(["free", "plan"]);
  });
});

describe("人数新鲜度（任务 018）", () => {
  it("set 写入刷新时间，isEnrollmentStale 按阈值判定", async () => {
    let now = 1_000_000;
    const cache = new CourseCache({ dir: tempDir, now: () => now });
    const courses = [course({ course_code: "C1", seq_code: "01", name: "A" })];

    await cache.set("free", courses, "2026-2027-1-1", now);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBe(now);
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(false);

    now += 43200 * 1000 + 1;
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(true);
    // 12 小时过期不改缓存 TTL，课程仍可读。
    expect(await cache.get("free")).toHaveLength(1);
  });

  it("旧缓存缺 enrollmentsUpdatedAt 视为过期但课程仍可读", async () => {
    const cache = new CourseCache({ dir: tempDir });
    await cache.set("free", [
      course({ course_code: "C1", seq_code: "01", name: "A" }),
    ]);

    expect(await cache.get("free")).toHaveLength(1);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBeNull();
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(true);
  });

  it("updateEnrollments 成功后写入刷新时间（值未变也刷新）", async () => {
    let now = 2_000_000;
    const cache = new CourseCache({ dir: tempDir, now: () => now });
    await cache.set("free", [
      course({ course_code: "C1", seq_code: "01", name: "A", enrolled: 1 }),
    ]);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBeNull();

    await cache.updateEnrollments([
      { course_code: "C1", seq_code: "01", enrolled: 5 },
    ]);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBe(now);
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(false);

    now += 1000;
    await cache.updateEnrollments([
      { course_code: "C1", seq_code: "01", enrolled: 5 },
    ]);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBe(now);
  });
});
