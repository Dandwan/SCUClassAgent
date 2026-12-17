import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import { CourseCache } from "../src/cache/cacheManager.js";
import type { HttpResponse } from "../src/lib/http.js";
import type { CourseInfo } from "../src/models/schemas.js";
import { courseRoutes, selectionProbability } from "../src/routers/courses.js";
import { debugSelectRoutes } from "../src/routers/debugSelect.js";
import { scheduleRoutes } from "../src/routers/schedule.js";
import {
  resetCourseScraperState,
  type ScraperClient,
} from "../src/scraper/courses.js";
import { resetScheduleCache } from "../src/scraper/schedule.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "scraper");
const BASE = "http://zhjw.scu.edu.cn";

let tempDir: string;
let cache: CourseCache;
let app: FastifyInstance;
let sessionCookie: string;
let loggedIn: boolean;
let client: ScraperClient;

type Handler = (
  url: string,
  options: { method?: string; body?: string | Buffer | Uint8Array; headers?: Record<string, string> },
) => HttpResponse | Promise<HttpResponse>;

function jsonResponse(value: unknown, statusCode = 200): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "application/json;charset=utf-8" },
    body: Buffer.from(JSON.stringify(value), "utf8"),
    url: `${BASE}/mock`,
    setCookie: [],
  };
}

function textResponse(text: string, statusCode = 200): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "text/plain;charset=utf-8" },
    body: Buffer.from(text, "utf8"),
    url: `${BASE}/mock`,
    setCookie: [],
  };
}

function htmlResponse(html: string): HttpResponse {
  return {
    statusCode: 200,
    headers: { "content-type": "text/html;charset=utf-8" },
    body: Buffer.from(html, "utf8"),
    url: `${BASE}/mock`,
    setCookie: [],
  };
}

function makeClient(handler: Handler): ScraperClient {
  return {
    fetch: async (url, options) => handler(url, options ?? {}),
  };
}

async function loadFixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(FIXTURES, name), "utf8"));
}

function cookieFromResponse(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw)
    ? raw.map(String)
    : raw === undefined
      ? []
      : [String(raw)];
  const sid = values.find((value) => value.startsWith("sid="));
  return sid ? (sid.split(";", 1)[0] ?? "") : "";
}

/** 允许各测试覆盖教务响应；默认覆盖常用端点。 */
function defaultHandler(overrides: Partial<Record<string, Handler>> = {}): Handler {
  return async (url, options) => {
    for (const [fragment, handler] of Object.entries(overrides)) {
      if (handler && url.includes(fragment)) {
        return handler(url, options);
      }
    }
    if (url.includes("/freeCourse/courseList")) {
      return jsonResponse(await loadFixture("courses-free.json"));
    }
    if (url.includes("/thisSemesterCurriculum/callback")) {
      return jsonResponse(await loadFixture("schedule.json"));
    }
    if (url.includes("/viewXkCount/")) {
      return textResponse("40");
    }
    if (url.includes("/selectCourse/getYzmPic")) {
      return {
        statusCode: 200,
        headers: { "content-type": "image/png" },
        body: Buffer.from([1, 2, 3]),
        url: `${BASE}/mock`,
        setCookie: [],
      };
    }
    if (url.includes("/selectCourse/index")) {
      return htmlResponse('<input id="tokenValue" value="tok-1" />');
    }
    if (url.includes("/freeCourse/index")) {
      return htmlResponse('<input name="fajhh" value="FA-1" />');
    }
    if (url.includes("/checkInputCodeAndSubmit")) {
      return jsonResponse({ result: "ok", token: "tok-2" });
    }
    if (url.includes("/selectCourses/waitingfor")) {
      return jsonResponse({ result: "ok" });
    }
    return jsonResponse({});
  };
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-courses-router-"));
  cache = new CourseCache({ dir: tempDir });
  loggedIn = true;
  resetCourseScraperState();
  resetScheduleCache();

  client = makeClient(defaultHandler());

  const manager = {
    isLoggedIn: async (): Promise<boolean> => loggedIn,
    getOrCreate: async (): Promise<ScraperClient> => client,
  };

  app = createBaseApp({ cookieSecret: "test-secret" });
  app.get("/test/session", async (_request, reply) => {
    reply.setCookie("sid", "session-1", { signed: true, path: "/" });
    return { ok: true };
  });
  await app.register(courseRoutes, {
    prefix: "/api",
    manager,
    cache,
    baseUrl: BASE,
  });
  await app.register(scheduleRoutes, {
    prefix: "/api",
    manager,
    baseUrl: BASE,
  });
  await app.register(debugSelectRoutes, {
    prefix: "/api",
    manager,
    baseUrl: BASE,
  });
  await app.ready();

  const sessionResponse = await app.inject({
    method: "GET",
    url: "/test/session",
  });
  sessionCookie = cookieFromResponse(sessionResponse.headers);
  expect(sessionCookie).toMatch(/^sid=/);
});

afterEach(async () => {
  await app?.close();
  await rm(tempDir, { recursive: true, force: true });
  resetCourseScraperState();
  resetScheduleCache();
});

function get(url: string) {
  return app.inject({
    method: "GET",
    url,
    headers: { cookie: sessionCookie },
  });
}

describe("鉴权", () => {
  it("未登录时课程与课表返回 401", async () => {
    loggedIn = false;
    const courses = await get("/api/courses");
    expect(courses.statusCode).toBe(401);
    expect(courses.json()).toEqual({ success: false, error: "未登录" });

    const schedule = await get("/api/schedule");
    expect(schedule.statusCode).toBe(401);
    expect(schedule.json()).toEqual({ success: false, error: "未登录" });
  });
});

describe("GET /courses", () => {
  it("返回分页课程并计算选中概率", async () => {
    const response = await get("/api/courses?page=1&page_size=1");
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      success: boolean;
      data: {
        items: CourseInfo[];
        total: number;
        page: number;
        page_size: number;
      };
    };
    expect(body.success).toBe(true);
    expect(body.data.total).toBe(2);
    expect(body.data.page).toBe(1);
    expect(body.data.page_size).toBe(1);
    expect(body.data.items).toHaveLength(1);
    const item = body.data.items[0]!;
    expect(item.course_code).toBe("304065010");
    expect(item.enrolled).toBe(40);
    // 选中概率 = 余量 / (已选人数 + 1) = 30 / 41（任务 016）。
    expect(item.selection_probability).toBeCloseTo(30 / 41);
  });

  it("skip_enrollments 与概率排序（缓存命中不刷新人数）", async () => {
    await cache.set("free", await loadCourses());
    const response = await get(
      "/api/courses?skip_enrollments=true&sort_by=probability_desc",
    );
    const body = response.json() as {
      data: { items: CourseInfo[] };
    };
    expect(body.data.items.map((item) => item.name)).toEqual([
      "数据结构",
      "操作系统",
    ]);
    expect(body.data.items[0]!.enrolled).toBe(0);
  });

  it("全量网络抓取后并发刷新人数并写入新鲜度", async () => {
    const response = await get("/api/courses?page=1&page_size=50");
    expect(response.statusCode).toBe(200);

    const cached = await cache.get("free");
    expect(cached).not.toBeNull();
    expect(cached!.every((item) => item.enrolled === 40)).toBe(true);
    expect(await cache.getEnrollmentsUpdatedAt("free")).not.toBeNull();
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(false);
  });

  it("hide_conflict 过滤与已有课表冲突的课程", async () => {
    const response = await get("/api/courses?hide_conflict=true");
    const body = response.json() as { data: { items: CourseInfo[] } };
    expect(body.data.items.map((item) => item.name)).toEqual(["操作系统"]);
  });

  it("关键词过滤带 matched_fields", async () => {
    const response = await get("/api/courses?keyword=数据");
    const body = response.json() as { data: { items: CourseInfo[] } };
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0]!.matched_fields).toEqual(["name"]);
  });

  it("非法分页参数返回 422", async () => {
    const response = await get("/api/courses?page=0");
    expect(response.statusCode).toBe(422);
    const body = response.json() as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toContain("请求参数校验失败");
  });

  it("上游失败返回 502 可读错误", async () => {
    client = makeClient(async () => {
      throw new Error("upstream down");
    });
    const response = await get("/api/courses");
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      success: false,
      error: "课程数据获取失败，教务系统暂时无法访问",
    });
  });
});

describe("选中概率公式（任务 013 s4 / 014 s3 / 016）", () => {
  function course(overrides: Partial<{
    capacity: number;
    remaining: number;
    enrolled: number;
    selection_mode: string;
  }> = {}) {
    return {
      capacity: 100,
      remaining: 10,
      enrolled: 20,
      selection_mode: "志愿式",
      ...overrides,
    };
  }

  it("正常已选人数使用 余量 ÷ (已选人数 + 1)", () => {
    expect(
      selectionProbability(course({ capacity: 200, remaining: 30, enrolled: 60 })),
    ).toBeCloseTo(30 / 61);
    expect(
      selectionProbability(course({ capacity: 100, remaining: 50, enrolled: 50 })),
    ).toBeCloseTo(50 / 51);
  });

  it("未刷新已选人数时用容量减余量回退（1/50 约 2%）", () => {
    expect(
      selectionProbability(course({ capacity: 50, remaining: 1, enrolled: 0 })),
    ).toBeCloseTo(1 / 50);
  });

  it("余量为 0 且已选人数缺失时返回 0", () => {
    expect(
      selectionProbability(course({ capacity: 100, remaining: 0, enrolled: 0 })),
    ).toBe(0);
  });

  it("回退后已选人数仍为 0 时返回 100%", () => {
    expect(
      selectionProbability(course({ capacity: 10, remaining: 10, enrolled: 0 })),
    ).toBe(1);
  });

  it("容量为 0 返回 0", () => {
    expect(
      selectionProbability(course({ capacity: 0, remaining: 0, enrolled: 10 })),
    ).toBe(0);
    expect(
      selectionProbability(course({ capacity: 0, remaining: 3, enrolled: 0 })),
    ).toBe(0);
  });

  it("直选模式余量 > 0 返回 1，无余量返回 0", () => {
    expect(
      selectionProbability(course({ selection_mode: "直选式", remaining: 1, enrolled: 100 })),
    ).toBe(1);
    expect(
      selectionProbability(course({ selection_mode: "直选式", remaining: 0, enrolled: 100 })),
    ).toBe(0);
  });

  it("真实已选人数优先于容量回退", () => {
    // 回退会得到 45，真实 enrolled=10 时应为 5/(10+1)。
    expect(
      selectionProbability(course({ capacity: 50, remaining: 5, enrolled: 10 })),
    ).toBeCloseTo(5 / 11);
  });

  it("余量大于已选人数时 clamp 到 1", () => {
    expect(selectionProbability(course({ remaining: 50, enrolled: 10 }))).toBe(1);
  });

  it("结果始终有限且在 0–1", () => {
    const cases = [
      course({ capacity: 50, remaining: 1, enrolled: 0 }),
      course({ capacity: 50, remaining: 0, enrolled: 0 }),
      course({ capacity: 0, remaining: 5, enrolled: 0 }),
      course({ capacity: 10, remaining: 10, enrolled: 0 }),
    ];
    for (const c of cases) {
      const p = selectionProbability(c);
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });
});

describe("刷新余量", () => {
  it("POST /courses/refresh-enrollments 并发查询并返回统计", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/courses/refresh-enrollments",
      headers: { cookie: sessionCookie },
      payload: {
        courses: [
          { course_code: "C1", seq_code: "01" },
          { course_code: "C2", seq_code: "02" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      data: {
        updates: Array<{ course_code: string; enrolled: number }>;
        updated: number;
        failed: number;
        updated_at: number;
      };
    };
    expect(body.data.updates).toEqual([
      { course_code: "C1", seq_code: "01", enrolled: 40 },
      { course_code: "C2", seq_code: "02", enrolled: 40 },
    ]);
    expect(body.data.updated).toBe(2);
    expect(body.data.failed).toBe(0);
    expect(typeof body.data.updated_at).toBe("number");
    expect(body.data.updated_at).toBeGreaterThan(0);
  });

  it("刷新时单门失败计入 failed 且不影响其它课程", async () => {
    client = makeClient(
      defaultHandler({
        "/C2/": async () => textResponse("not-a-number"),
      }),
    );
    await rebuildApp(client);

    const response = await app.inject({
      method: "POST",
      url: "/api/courses/refresh-enrollments",
      headers: { cookie: sessionCookie },
      payload: {
        courses: [
          { course_code: "C1", seq_code: "01" },
          { course_code: "C2", seq_code: "02" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      data: {
        updates: Array<{ course_code: string; enrolled: number }>;
        updated: number;
        failed: number;
      };
    };
    expect(body.data.updates).toEqual([
      { course_code: "C1", seq_code: "01", enrolled: 40 },
    ]);
    expect(body.data.updated).toBe(1);
    expect(body.data.failed).toBe(1);
  });

  it("刷新人数前自动推断学期并使用推断值查询", async () => {
    const fixture = (await loadFixture("courses-free.json")) as {
      rwRxkZlList: Array<Record<string, unknown>>;
    };
    for (const item of fixture.rwRxkZlList) {
      item.zxjxjhh = "2026-2027-2-1";
    }
    const enrollmentUrls: string[] = [];
    client = makeClient(
      defaultHandler({
        "/freeCourse/courseList": async () => jsonResponse(fixture),
        "/viewXkCount/": async (url) => {
          enrollmentUrls.push(url);
          return textResponse("63");
        },
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/courses/refresh-enrollments",
      headers: { cookie: sessionCookie },
      payload: { courses: [{ course_code: "C1", seq_code: "01" }] },
    });
    expect(response.statusCode).toBe(200);
    expect(
      (response.json() as { data: { updates: Array<{ enrolled: number }> } })
        .data.updates,
    ).toEqual([{ course_code: "C1", seq_code: "01", enrolled: 63 }]);
    expect(enrollmentUrls).toHaveLength(1);
    expect(enrollmentUrls[0]).toContain("/2026-2027-2-1/C1/01");
    expect(enrollmentUrls[0]).not.toContain("/2026-2027-1-1/");
    expect(await cache.getPlanCode("free")).toBe("2026-2027-2-1");
  });
});

describe("缓存与筛选", () => {
  it("GET/DELETE /courses/cache 与 PATCH enrollments", async () => {
    await cache.set("free", [
      {
        course_code: "C1",
        seq_code: "01",
        name: "A",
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
        enrolled: 1,
        remaining: 0,
        week_desc: "",
        selection_probability: 0,
        matched_fields: [],
      },
    ]);

    const all = await get("/api/courses/cache");
    expect(all.statusCode).toBe(200);
    expect(Array.isArray((all.json() as { data: unknown }).data)).toBe(true);

    const one = await get("/api/courses/cache?mode=free");
    const oneBody = one.json() as {
      data: { exists: boolean; mode: string; courseCount: number };
    };
    expect(oneBody.data).toMatchObject({
      exists: true,
      mode: "free",
      courseCount: 1,
    });

    // 对齐 Python：请求体模型只含课程标识，缺少 enrolled 时补丁跳过。
    const patch = await app.inject({
      method: "PATCH",
      url: "/api/courses/cache/enrollments",
      headers: { cookie: sessionCookie },
      payload: { courses: [{ course_code: "C1", seq_code: "01" }] },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { data: { updated: number } }).data.updated).toBe(0);

    // 携带 enrolled 时更新缓存中的已选人数（任务 013 s4 刷新人数持久化）。
    const patchWithEnrolled = await app.inject({
      method: "PATCH",
      url: "/api/courses/cache/enrollments",
      headers: { cookie: sessionCookie },
      payload: { courses: [{ course_code: "C1", seq_code: "01", enrolled: 5 }] },
    });
    expect(patchWithEnrolled.statusCode).toBe(200);
    expect(
      (patchWithEnrolled.json() as { data: { updated: number } }).data.updated,
    ).toBe(1);
    // PATCH 写回人数后同步刷新新鲜度时间（任务 018）。
    expect(await cache.getEnrollmentsUpdatedAt("free")).not.toBeNull();
    expect(await cache.isEnrollmentStale("free", 43200)).toBe(false);

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/courses/cache?mode=free",
      headers: { cookie: sessionCookie },
    });
    expect((deleted.json() as { data: { deleted: number } }).data).toEqual({
      deleted: 1,
      mode: "free",
    });
  });

  it("GET /courses/majors 从缓存提取专业", async () => {
    await cache.set("free", await loadCourses());
    const response = await get("/api/courses/majors");
    expect(response.statusCode).toBe(200);
    const body = response.json() as { data: string[] };
    expect(body.data).toContain("计算机科学与技术");
    expect(body.data).toContain("软件工程");
  });

  it("GET /courses/filters 使用注入的筛选提供器", async () => {
    const filterClient = makeClient(async () => jsonResponse({}));
    const filterApp = createBaseApp({ cookieSecret: "test-secret" });
    filterApp.get("/test/session", async (_request, reply) => {
      reply.setCookie("sid", "session-1", { signed: true, path: "/" });
      return { ok: true };
    });
    await filterApp.register(courseRoutes, {
      prefix: "/api",
      manager: {
        isLoggedIn: async () => true,
        getOrCreate: async () => filterClient,
      },
      cache,
      baseUrl: BASE,
      filterOptions: {
        get: async () => ({
          departments: [{ code: "205", name: "计算机学院" }],
          categories: [],
          categories2: [],
          campuses: [],
        }),
      },
    });
    await filterApp.ready();
    const session = cookieFromResponse(
      (await filterApp.inject({ method: "GET", url: "/test/session" })).headers,
    );
    const response = await filterApp.inject({
      method: "GET",
      url: "/api/courses/filters",
      headers: { cookie: session },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { data: unknown }).data).toEqual({
      departments: [{ code: "205", name: "计算机学院" }],
      categories: [],
      categories2: [],
      campuses: [],
    });
    await filterApp.close();
  });
});

describe("验证码与详情", () => {
  it("GET /courses/select/captcha 返回 Base64 DataURL", async () => {
    const response = await get("/api/courses/select/captcha");
    expect(response.statusCode).toBe(200);
    expect((response.json() as { data: { captcha: string } }).data).toEqual({
      captcha: "data:image/png;base64,AQID",
    });
  });

  it("GET /courses/{code} 命中与 404", async () => {
    client = makeClient(
      defaultHandler({
        "/freeCourse/courseList": async () =>
          jsonResponse(await loadFixture("course-detail.json")),
      }),
    );
    // 路由已持有旧 client 引用，重新注册以注入新客户端。
    await rebuildApp(client);

    const found = await get("/api/courses/304065012");
    expect(found.statusCode).toBe(200);
    expect((found.json() as { data: CourseInfo }).data.name).toBe(
      "数据库系统",
    );

    const missing = await get("/api/courses/not-exist");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      success: false,
      error: "未找到课程: not-exist",
    });
  });
});

describe("选课", () => {
  it("POST /courses/select 成功路径", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/courses/select",
      headers: { cookie: sessionCookie },
      payload: { course_code: "C1", seq_code: "01", input_code: "1234" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: true,
      data: { message: "选课成功" },
    });
  });

  it("POST /courses/select 需要验证码时返回可读错误", async () => {
    client = makeClient(
      defaultHandler({
        "/checkInputCodeAndSubmit": async () =>
          jsonResponse({ result: "验证码错误" }),
      }),
    );
    await rebuildApp(client);

    const response = await app.inject({
      method: "POST",
      url: "/api/courses/select",
      headers: { cookie: sessionCookie },
      payload: { course_code: "C1", seq_code: "01" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: false,
      error: "需要验证码",
    });
  });

  it("POST /courses/select-batch 汇总逐门结果", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/courses/select-batch",
      headers: { cookie: sessionCookie },
      payload: {
        courses: [
          { course_code: "C1", seq_code: "01" },
          { course_code: "C2", seq_code: "02" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      data: {
        results: Array<{ course_code: string; success: boolean }>;
        summary: {
          total: number;
          success: number;
          need_captcha: number;
          failed: number;
        };
      };
    };
    expect(body.data.results).toHaveLength(2);
    expect(body.data.results.every((item) => item.success)).toBe(true);
    expect(body.data.summary).toEqual({
      total: 2,
      success: 2,
      need_captcha: 0,
      failed: 0,
    });
  });
});

describe("课表与调试路由", () => {
  it("GET /schedule 成功与 502", async () => {
    const ok = await get("/api/schedule");
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { data: unknown[] }).data).toHaveLength(2);

    client = makeClient(async () => {
      throw new Error("down");
    });
    const failing = await get("/api/schedule");
    expect(failing.statusCode).toBe(502);
    expect(failing.json()).toEqual({
      success: false,
      error: "课表数据获取失败，教务系统暂时无法访问",
    });
  });

  it("GET /debug/step-by-step 返回四步原始信息", async () => {
    const response = await get("/api/debug/step-by-step");
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      steps: Array<{ step: string }>;
    };
    expect(body.steps.map((step) => step.step)).toEqual([
      "1_fetch_token",
      "2_fetch_fajhh",
      "3_check",
      "4_waitingfor",
    ]);
  });
});

async function loadCourses(): Promise<CourseInfo[]> {
  const { parseCourseListResponse } = await import("../src/scraper/courses.js");
  return parseCourseListResponse("free", await loadFixture("courses-free.json"));
}

async function rebuildApp(nextClient: ScraperClient): Promise<void> {
  await app.close();
  app = createBaseApp({ cookieSecret: "test-secret" });
  app.get("/test/session", async (_request, reply) => {
    reply.setCookie("sid", "session-1", { signed: true, path: "/" });
    return { ok: true };
  });
  const manager = {
    isLoggedIn: async (): Promise<boolean> => loggedIn,
    getOrCreate: async (): Promise<ScraperClient> => nextClient,
  };
  await app.register(courseRoutes, {
    prefix: "/api",
    manager,
    cache,
    baseUrl: BASE,
  });
  await app.register(scheduleRoutes, {
    prefix: "/api",
    manager,
    baseUrl: BASE,
  });
  await app.register(debugSelectRoutes, {
    prefix: "/api",
    manager,
    baseUrl: BASE,
  });
  await app.ready();
}
