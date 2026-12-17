import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CourseCache } from "../src/cache/cacheManager.js";
import type { HttpResponse } from "../src/lib/http.js";
import type { CourseInfo } from "../src/models/schemas.js";
import {
  applyLocalFilters,
  batchFetchEnrollments,
  ensureCachedPlanCode,
  extractMajorsFromCourses,
  fetchAvailableCourses,
  fetchCourseEnrollment,
  getCachedPlanCode,
  isMajorEligible,
  mergeMultiSlotCourses,
  parseCourseListResponse,
  parseFreeCourse,
  parsePlanCourse,
  parseRestriction,
  parseTeachingTime,
  refreshEnrollments,
  resetCourseScraperState,
  setCachedPlanCode,
  type EnrollmentTarget,
  type ScraperClient,
} from "../src/scraper/courses.js";
import { settings } from "../src/config.js";
import { extractSelectionResult } from "../src/routers/courses.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "scraper");

let tempDir: string;
let cache: CourseCache;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-course-scraper-"));
  cache = new CourseCache({ dir: tempDir });
  resetCourseScraperState();
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
  resetCourseScraperState();
});

async function loadFixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(FIXTURES, name), "utf8"));
}

/** 深拷贝夹具并把自由选课条目的学期改为指定值。 */
function withPlanCode(fixture: unknown, planCode: string): unknown {
  const clone = structuredClone(fixture) as {
    rwRxkZlList?: Array<Record<string, unknown>>;
  };
  for (const item of clone.rwRxkZlList ?? []) {
    item.zxjxjhh = planCode;
  }
  return clone;
}

function jsonResponse(
  value: unknown,
  statusCode = 200,
): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "application/json;charset=utf-8" },
    body: Buffer.from(JSON.stringify(value), "utf8"),
    url: "http://zhjw.scu.edu.cn/mock",
    setCookie: [],
  };
}

function textResponse(text: string, statusCode = 200): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "text/plain;charset=utf-8" },
    body: Buffer.from(text, "utf8"),
    url: "http://zhjw.scu.edu.cn/mock",
    setCookie: [],
  };
}

function makeClient(
  handler: (
    url: string,
    options: unknown,
  ) => Promise<HttpResponse>,
): ScraperClient {
  return { fetch: handler };
}

function fixtureClient(
  value: unknown,
  counter?: { calls: number },
): ScraperClient {
  return makeClient(async () => {
    if (counter) {
      counter.calls += 1;
    }
    return jsonResponse(value);
  });
}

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

describe("parseRestriction / isMajorEligible", () => {
  it("解析包含与排除专业", () => {
    expect(
      parseRestriction("限制专业：计算机科学与技术,软件工程"),
    ).toEqual([["计算机科学与技术", "软件工程"], []]);
    expect(parseRestriction("不面向：物联网工程")).toEqual([
      [],
      ["物联网工程"],
    ]);
    expect(
      parseRestriction("限制专业：计算机科学与技术；不面向：物联网工程"),
    ).toEqual([["计算机科学与技术"], ["物联网工程"]]);
    expect(parseRestriction("面向全校")).toEqual([[], []]);
    expect(parseRestriction("")).toEqual([[], []]);
  });

  it("专业资格判定：包含/排除/无限制", () => {
    expect(
      isMajorEligible(
        "计算机科学与技术",
        "限制专业：计算机科学与技术,软件工程",
      ),
    ).toBe(true);
    expect(
      isMajorEligible("外国语学院", "限制专业：计算机科学与技术,软件工程"),
    ).toBe(false);
    expect(
      isMajorEligible("物联网工程", "不面向：计算机科学与技术"),
    ).toBe(true);
    expect(
      isMajorEligible("计算机科学与技术", "不面向：计算机科学与技术"),
    ).toBe(false);
    expect(isMajorEligible("数学学院", "不限")).toBe(true);
  });

  it("从课程限制中提取唯一专业名并排序", () => {
    const majors = extractMajorsFromCourses([
      course({
        course_code: "1",
        seq_code: "1",
        name: "A",
        restriction: "限制专业：计算机科学与技术,软件工程",
      }),
      course({
        course_code: "2",
        seq_code: "1",
        name: "B",
        restriction: "限制专业：软件工程；不面向：数学学院",
      }),
    ]);
    expect(majors).toEqual(["数学学院", "计算机科学与技术", "软件工程"]);
  });
});

describe("parseTeachingTime / parseFreeCourse / parsePlanCourse", () => {
  it("解析教学时间兜底文本", () => {
    expect(parseTeachingTime("星期二[5-6节]星期四[7-8节]")).toEqual([
      { weekday: 2, start_period: 5, duration: 2 },
      { weekday: 4, start_period: 7, duration: 2 },
    ]);
    expect(parseTeachingTime("周1第3-4节")).toEqual([
      { weekday: 1, start_period: 3, duration: 2 },
    ]);
    expect(parseTeachingTime("星期五 9-10节")).toEqual([
      { weekday: 5, start_period: 9, duration: 2 },
    ]);
    expect(parseTeachingTime("")).toEqual([]);
  });

  it("自由选课字段逐项映射", async () => {
    const fixture = (await loadFixture("courses-free.json")) as {
      rwRxkZlList: Array<Record<string, unknown>>;
    };
    const parsed = parseCourseListResponse("free", fixture);
    expect(parsed).toHaveLength(2);

    const first = parsed[0]!;
    expect(first).toMatchObject({
      course_code: "304065010",
      seq_code: "01",
      name: "数据结构",
      teachers: ["张三", "李四"],
      credit: 3.5,
      exam_type: "考试",
      department: "计算机学院",
      department_code: "205",
      course_category: "专业核心课",
      course_category_code: "2",
      course_category2: "计算机类",
      course_category2_code: "21",
      selection_mode: "志愿式",
      restriction: "限制专业：计算机科学与技术,软件工程",
      campus: "江安",
      classroom: "江安一教 A101",
      capacity: 120,
      remaining: 30,
      week_desc: "1-16周",
    });
    expect(first.time_slots).toEqual([
      { weekday: 1, start_period: 3, duration: 2 },
    ]);

    const second = parsed[1]!;
    expect(second.time_slots).toEqual([
      { weekday: 2, start_period: 5, duration: 2 },
      { weekday: 4, start_period: 7, duration: 2 },
    ]);
    expect(second.classroom).toBe("望江二教 B202");
    expect(second.capacity).toBe(80);
    expect(second.remaining).toBe(0);
  });

  it("方案选课字段逐项映射", async () => {
    const fixture = (await loadFixture("courses-plan.json")) as {
      rwfalist: Array<Record<string, unknown>>;
    };
    const parsed = parseCourseListResponse("plan", fixture);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      course_code: "P001",
      seq_code: "1",
      name: "高等数学",
      teachers: ["赵六"],
      credit: 4,
      exam_type: "考试",
      department: "数学学院",
      course_category: "公共基础课",
      campus: "江安",
      classroom: "江安一教 C303",
      capacity: 200,
      remaining: 50,
      week_desc: "1-16周",
      time_slots: [{ weekday: 2, start_period: 1, duration: 2 }],
    });
  });

  it("单条解析失败返回 null", () => {
    expect(parseFreeCourse({ kch: "", kcm: "" })).toBeNull();
    expect(parsePlanCourse({ courseNum: "", courseName: "" })).toBeNull();
    // 越界节次导致校验失败。
    expect(
      parseFreeCourse({
        kch: "1",
        kxh: "1",
        kcm: "越界",
        skxq: "8",
        skjc: "1",
        cxjc: "1",
      }),
    ).toBeNull();
  });
});

describe("mergeMultiSlotCourses", () => {
  it("合并同一课程的多时间段与教室并排序", () => {
    const base = course({
      course_code: "C1",
      seq_code: "01",
      name: "合并课",
      classroom: "A101",
      time_slots: [{ weekday: 3, start_period: 5, duration: 2 }],
    });
    const extra = course({
      course_code: "C1",
      seq_code: "01",
      name: "合并课",
      classroom: "B202",
      time_slots: [
        { weekday: 1, start_period: 1, duration: 2 },
        { weekday: 3, start_period: 5, duration: 2 },
      ],
    });

    const merged = mergeMultiSlotCourses([base, extra]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.time_slots).toEqual([
      { weekday: 1, start_period: 1, duration: 2 },
      { weekday: 3, start_period: 5, duration: 2 },
    ]);
    expect(merged[0]!.classroom).toBe("A101、B202");
  });
});

describe("fetchAvailableCourses", () => {
  it("拉取 free 课程、记录 planCode 并写入缓存", async () => {
    const fixture = await loadFixture("courses-free.json");
    const counter = { calls: 0 };
    const client = fixtureClient(fixture, counter);

    const courses = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });

    expect(counter.calls).toBe(1);
    expect(courses).toHaveLength(2);
    expect(getCachedPlanCode()).toBe("2026-2027-1-1");
    expect(await cache.get("free")).toHaveLength(2);

    // 第二次命中缓存，不再请求上游。
    const again = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });
    expect(counter.calls).toBe(1);
    expect(again).toHaveLength(2);

    // forceRefresh 强制重新请求。
    await fetchAvailableCourses(client, {
      mode: "free",
      forceRefresh: true,
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });
    expect(counter.calls).toBe(2);
  });

  it("命中磁盘缓存时恢复持久化 planCode", async () => {
    const fixture = withPlanCode(
      await loadFixture("courses-free.json"),
      "2026-2027-2-1",
    );
    const counter = { calls: 0 };
    const client = fixtureClient(fixture, counter);

    await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });
    expect(getCachedPlanCode()).toBe("2026-2027-2-1");
    expect(await cache.getPlanCode("free")).toBe("2026-2027-2-1");

    // 模拟进程重启：清空内存后再次命中磁盘缓存，应恢复学期。
    resetCourseScraperState();
    const restored = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });
    expect(restored).toHaveLength(2);
    expect(counter.calls).toBe(1);
    expect(getCachedPlanCode()).toBe("2026-2027-2-1");
  });

  it("应用关键词、教师、校区、类别与专业本地过滤", async () => {
    const fixture = await loadFixture("courses-free.json");
    const client = fixtureClient(fixture);

    const byKeyword = await fetchAvailableCourses(client, {
      mode: "free",
      filters: { keyword: "数据" },
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(byKeyword).toHaveLength(1);
    expect(byKeyword[0]!.matched_fields).toEqual(["name"]);

    const byTeacher = await fetchAvailableCourses(client, {
      mode: "free",
      filters: { teacher: "王五" },
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(byTeacher.map((item) => item.name)).toEqual(["操作系统"]);

    const byCampus = await fetchAvailableCourses(client, {
      mode: "free",
      filters: { campus: "望江" },
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(byCampus.map((item) => item.name)).toEqual(["操作系统"]);

    const byCategory = await fetchAvailableCourses(client, {
      mode: "free",
      filters: { course_category: "计算机类" },
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(byCategory.map((item) => item.name)).toEqual(["数据结构"]);

    const byMajor = await fetchAvailableCourses(client, {
      mode: "free",
      filters: { my_major: "外国语学院" },
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(byMajor.map((item) => item.name)).toEqual(["操作系统"]);
  });

  it("上游非 2xx 或非法 JSON 抛出可读错误", async () => {
    const failing = makeClient(async () =>
      jsonResponse({ message: "boom" }, 500),
    );
    await expect(
      fetchAvailableCourses(failing, {
        cache,
        baseUrl: "http://zhjw.scu.edu.cn",
      }),
    ).rejects.toMatchObject({ statusCode: 502 });

    const invalid = makeClient(async () => textResponse("not-json"));
    await expect(
      fetchAvailableCourses(invalid, {
        forceRefresh: true,
        cache,
        baseUrl: "http://zhjw.scu.edu.cn",
      }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });

  it("plan 模式解析 rwfalist", async () => {
    const fixture = await loadFixture("courses-plan.json");
    const courses = await fetchAvailableCourses(fixtureClient(fixture), {
      mode: "plan",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(courses).toHaveLength(1);
    expect(courses[0]!.course_code).toBe("P001");
  });
});

describe("ensureCachedPlanCode", () => {
  it("已有内存值时不抓取", async () => {
    setCachedPlanCode("2026-2027-2-1");
    const counter = { calls: 0 };
    const client = fixtureClient({}, counter);
    await expect(ensureCachedPlanCode(client, cache)).resolves.toBe(
      "2026-2027-2-1",
    );
    expect(counter.calls).toBe(0);
  });

  it("内存为空时从任一模式缓存恢复", async () => {
    await cache.set("plan", [], "2026-2027-2-1");
    const counter = { calls: 0 };
    const client = fixtureClient({}, counter);
    await expect(ensureCachedPlanCode(client, cache)).resolves.toBe(
      "2026-2027-2-1",
    );
    expect(counter.calls).toBe(0);
  });

  it("缺失时单飞抓取一次 free 列表并写回缓存", async () => {
    const fixture = withPlanCode(
      await loadFixture("courses-free.json"),
      "2026-2027-2-1",
    );
    const counter = { calls: 0 };
    const client = makeClient(async () => {
      counter.calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jsonResponse(fixture);
    });

    const [first, second] = await Promise.all([
      ensureCachedPlanCode(client, cache, { baseUrl: "http://zhjw.scu.edu.cn" }),
      ensureCachedPlanCode(client, cache, { baseUrl: "http://zhjw.scu.edu.cn" }),
    ]);
    expect(first).toBe("2026-2027-2-1");
    expect(second).toBe("2026-2027-2-1");
    expect(counter.calls).toBe(1);
    expect(await cache.getPlanCode("free")).toBe("2026-2027-2-1");
  });

  it("抓取失败回退 settings.planCode 且不抛错", async () => {
    const failing = makeClient(async () => {
      throw new Error("network down");
    });
    await expect(ensureCachedPlanCode(failing, cache)).resolves.toBe(
      settings.planCode,
    );
  });
});

describe("applyLocalFilters", () => {
  it("不修改原始课程对象（关键词匹配复制 matched_fields）", () => {
    const source = course({
      course_code: "C1",
      seq_code: "01",
      name: "数据结构",
      teachers: ["张三"],
    });
    const filtered = applyLocalFilters([source], { keyword: "张" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).not.toBe(source);
    expect(filtered[0]!.matched_fields).toEqual(["teachers"]);
    expect(source.matched_fields).toEqual([]);
  });
});

describe("选课结果解析", () => {
  it("从处理中页面提取 redisKey 并轮询结果", async () => {
    const html = await readFile(
      join(FIXTURES, "select-result.html"),
      "utf8",
    );
    const client = makeClient(async (url) => {
      expect(url).toContain("/selectResult/query");
      return jsonResponse({
        result: ["", "304065010_01:选课成功"],
        isFinish: true,
      });
    });

    const result = await extractSelectionResult(html, client, {
      baseUrl: "http://zhjw.scu.edu.cn",
      pollAttempts: 1,
      pollIntervalMs: 0,
      sleep: async () => undefined,
    });
    expect(result).toMatchObject({
      success: true,
      message: "选课成功",
      detail: "选课成功",
    });
  });

  it("冲突/失败文案判定为不成功", async () => {
    const html = await readFile(
      join(FIXTURES, "select-result.html"),
      "utf8",
    );
    const client = makeClient(async () =>
      jsonResponse({
        result: ["", "304065010_01:选课失败：时间冲突"],
        isFinish: true,
      }),
    );
    const result = await extractSelectionResult(html, client, {
      baseUrl: "http://zhjw.scu.edu.cn",
      pollAttempts: 1,
      pollIntervalMs: 0,
      sleep: async () => undefined,
    });
    expect(result.success).toBe(false);
    expect(result.message).toContain("时间冲突");
  });

  it("缺少 redisKey 时回退页面文本", async () => {
    const result = await extractSelectionResult(
      "<html><body><p>系统繁忙</p></body></html>",
      makeClient(async () => jsonResponse({})),
      { baseUrl: "http://zhjw.scu.edu.cn" },
    );
    expect(result.success).toBe(false);
    expect(result.message).toContain("系统繁忙");
  });
});

describe("任务 018 并发人数刷新与全量触发", () => {
  it("refreshEnrollments 遵守并发上限并跳过失败项", async () => {
    let active = 0;
    let maxActive = 0;
    const progress: number[] = [];
    const client = makeClient(async (url) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (url.includes("/C3/")) {
        return textResponse("not-a-number");
      }
      return textResponse("7");
    });

    const targets: EnrollmentTarget[] = Array.from(
      { length: 6 },
      (_unused, index) => ({
        course_code: `C${index + 1}`,
        seq_code: "01",
      }),
    );

    const result = await refreshEnrollments(client, targets, {
      concurrency: 2,
      planCode: "plan-1",
      baseUrl: "http://zhjw.scu.edu.cn",
      onProgress: (done) => progress.push(done),
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(result).toEqual({ updated: 5, failed: 1 });
    expect(progress).toHaveLength(6);
    expect(targets[0]!.enrolled).toBe(7);
    expect(targets[2]!.enrolled).toBeUndefined();
  });

  it("全量网络抓取后并发刷新人数并写入新鲜度", async () => {
    const fixture = await loadFixture("courses-free.json");
    const enrollmentUrls: string[] = [];
    const client = makeClient(async (url) => {
      if (url.includes("/viewXkCount/")) {
        enrollmentUrls.push(url);
        return textResponse("9");
      }
      return jsonResponse(fixture);
    });

    const courses = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });

    expect(courses).toHaveLength(2);
    expect(courses.every((item) => item.enrolled === 9)).toBe(true);
    expect(enrollmentUrls).toHaveLength(2);

    const cached = await cache.get("free");
    expect(cached![0]!.enrolled).toBe(9);
    expect(await cache.getEnrollmentsUpdatedAt("free")).not.toBeNull();
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(false);
  });

  it("缓存命中且人数新鲜时不刷新", async () => {
    const parsed = parseCourseListResponse(
      "free",
      await loadFixture("courses-free.json"),
    ).map((item) => ({ ...item, enrolled: 5 }));
    await cache.set("free", parsed, "2026-2027-1-1", Date.now());

    let enrollmentCalls = 0;
    const client = makeClient(async (url) => {
      if (url.includes("/viewXkCount/")) {
        enrollmentCalls += 1;
        return textResponse("9");
      }
      return jsonResponse(await loadFixture("courses-free.json"));
    });

    const courses = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });

    expect(enrollmentCalls).toBe(0);
    expect(courses.every((item) => item.enrolled === 5)).toBe(true);
  });

  it("refreshEnrollments=false 时网络抓取不刷新人数", async () => {
    const fixture = await loadFixture("courses-free.json");
    let enrollmentCalls = 0;
    const client = makeClient(async (url) => {
      if (url.includes("/viewXkCount/")) {
        enrollmentCalls += 1;
        return textResponse("9");
      }
      return jsonResponse(fixture);
    });

    const courses = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
      refreshEnrollments: false,
    });

    expect(courses).toHaveLength(2);
    expect(enrollmentCalls).toBe(0);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBeNull();
  });

  it("人数刷新全部失败时不阻断课程列表且不标记新鲜", async () => {
    const fixture = await loadFixture("courses-free.json");
    const client = makeClient(async (url) => {
      if (url.includes("/viewXkCount/")) {
        throw new Error("viewXkCount down");
      }
      return jsonResponse(fixture);
    });

    const courses = await fetchAvailableCourses(client, {
      mode: "free",
      cache,
      baseUrl: "http://zhjw.scu.edu.cn",
    });

    expect(courses).toHaveLength(2);
    expect(courses.every((item) => item.enrolled === 0)).toBe(true);
    expect(await cache.getEnrollmentsUpdatedAt("free")).toBeNull();
  });
});

describe("实时余量", () => {
  it("fetchCourseEnrollment 解析整数，异常返回 null", async () => {
    const ok = makeClient(async (url) => {
      expect(url).toContain(
        "/viewXkCount/2026-2027-1-1/304065010/01",
      );
      return textResponse("37");
    });
    expect(
      await fetchCourseEnrollment(
        ok,
        "2026-2027-1-1",
        "304065010",
        "01",
        { baseUrl: "http://zhjw.scu.edu.cn" },
      ),
    ).toBe(37);

    const bad = makeClient(async () => textResponse("not-a-number"));
    expect(
      await fetchCourseEnrollment(
        bad,
        "2026-2027-1-1",
        "1",
        "1",
        { baseUrl: "http://zhjw.scu.edu.cn" },
      ),
    ).toBeNull();

    const failing = makeClient(async () => {
      throw new Error("network down");
    });
    expect(
      await fetchCourseEnrollment(
        failing,
        "2026-2027-1-1",
        "1",
        "1",
        { baseUrl: "http://zhjw.scu.edu.cn" },
      ),
    ).toBeNull();
  });

  it("batchFetchEnrollments 顺序更新 enrolled 并保留 remaining", async () => {
    const courses = [
      course({
        course_code: "C1",
        seq_code: "01",
        name: "A",
        remaining: 30,
      }),
      course({
        course_code: "C2",
        seq_code: "02",
        name: "B",
        remaining: 5,
      }),
    ];
    const client = makeClient(async (url) => {
      if (url.includes("/C1/01")) {
        return textResponse("10");
      }
      return textResponse("bad");
    });

    const result = await batchFetchEnrollments(
      client,
      courses,
      "plan-1",
      { baseUrl: "http://zhjw.scu.edu.cn" },
    );
    expect(result[0]!.enrolled).toBe(10);
    expect(result[0]!.remaining).toBe(30);
    expect(result[1]!.enrolled).toBe(0);
  });
});
