/**
 * 课程 API 路由（对齐原 Python `routers/courses.py`）。
 *
 * - `GET /courses` — 课程列表（筛选、概率排序、分页、实时余量）；全量/强制
 *   抓取（网络请求）后默认并发刷新全部人数并写缓存（任务 018）。
 * - `POST /courses/refresh-enrollments` — 并发查询实时已选人数，返回统计。
 * - `GET /courses/filters` — 院系/类别/校区筛选选项。
 * - `GET /courses/majors` — 从限制文本提取专业名称。
 * - `GET/DELETE /courses/cache` — 磁盘缓存状态/清理。
 * - `PATCH /courses/cache/enrollments` — 仅更新缓存中的 `enrolled`。
 * - `GET /courses/select/captcha` — 验证码图片 Base64 DataURL。
 * - `GET /courses/{course_code}` — 单门课程详情。
 * - `POST /courses/select`、`POST /courses/select-batch` — 真实选课提交。
 *
 * 除调试端点的选课流程外，所有端点都要求已登录教务会话；错误响应统一
 * `{success:false,error}`，上游失败映射为 502 与可读中文文案。
 */

import * as cheerio from "cheerio";
import { z } from "zod";
import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";

import { settings } from "../config.js";
import { courseCache, type CourseCache } from "../cache/cacheManager.js";
import { errorMessage } from "../lib/errors.js";
import type { FilterOptions } from "../models/schemas.js";
import {
  batchSelectCourseRequestSchema,
  refreshEnrollmentRequestSchema,
  selectCourseRequestSchema,
  type BatchSelectCourseRequest,
  type EnrollmentUpdate,
  type RefreshEnrollmentRequest,
  type SelectCourseRequest,
  type SingleSelectResult,
} from "../models/schemas.js";
import {
  batchFetchEnrollments,
  ensureCachedPlanCode,
  extractMajorsFromCourses,
  fetchAvailableCourses,
  refreshEnrollments,
  type CourseScraperFilters,
  type EnrollmentTarget,
  type ScraperClient,
} from "../scraper/courses.js";
import { fetchUserSchedule } from "../scraper/schedule.js";
import { sessionIdFromRequest, FilterOptionsProvider } from "./proxy.js";
import { clientManager } from "../proxy/session.js";
import { decodeBuffer } from "../lib/text.js";

// ── 依赖接口 ─────────────────────────────────────────────────

/** 路由所需的最小会话管理器接口；`JwSessionManager` 结构上兼容。 */
export interface CourseSessionManager {
  isLoggedIn(sessionId: string): Promise<boolean>;
  getOrCreate(sessionId: string): Promise<ScraperClient>;
}

export interface CourseRoutesOptions {
  manager?: CourseSessionManager;
  cache?: CourseCache;
  filterOptions?: { get(request: FastifyRequest): Promise<FilterOptions> };
  baseUrl?: string;
}

// ── 查询参数解析 ─────────────────────────────────────────────

/**
 * 缓存余量补丁请求体：与刷新请求不同，允许携带 `enrolled`，
 * 使前端「刷新人数」后能把实时人数写回后端磁盘缓存（任务 013 s4）。
 */
const enrollmentCachePatchSchema = z.object({
  courses: z.array(
    z.object({
      course_code: z.string(),
      seq_code: z.string(),
      enrolled: z.number().int().nullable().optional(),
    }),
  ),
});

function toBoolean(value: unknown): unknown {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(text)) {
      return true;
    }
    if (["false", "0", "no", "off", ""].includes(text)) {
      return false;
    }
  }
  return value;
}

function toNumber(value: unknown): unknown {
  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? value : Number(text);
  }
  return value;
}

const booleanQuery = z.preprocess(toBoolean, z.boolean()).optional();
const numberQuery = z.preprocess(toNumber, z.number()).optional();
const probabilityQuery = z
  .preprocess(toNumber, z.number().min(0).max(1))
  .optional();
const pageQuery = z
  .preprocess(toNumber, z.number().int().min(1))
  .optional();
const pageSizeQuery = z
  .preprocess(toNumber, z.number().int().min(1).max(5000))
  .optional();

const coursesQuerySchema = z.object({
  mode: z.string().optional(),
  keyword: z.string().optional(),
  campus: z.string().optional(),
  teacher: z.string().optional(),
  department: z.string().optional(),
  course_category: z.string().optional(),
  hide_conflict: booleanQuery,
  sort_by: z.string().optional(),
  prob_min: probabilityQuery,
  prob_max: probabilityQuery,
  page: pageQuery,
  page_size: pageSizeQuery,
  skip_enrollments: booleanQuery,
  my_major: z.string().optional(),
});

type CoursesQuery = z.infer<typeof coursesQuerySchema>;

// ── 辅助函数 ─────────────────────────────────────────────────

function sendError(
  reply: FastifyReply,
  statusCode: number,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ success: false, error: message });
}

/** 校验登录并返回教务客户端；未登录时已发送 401。 */
async function requireClient(
  request: FastifyRequest,
  reply: FastifyReply,
  manager: CourseSessionManager,
): Promise<ScraperClient | null> {
  const sessionId = sessionIdFromRequest(request);
  if (!sessionId || !(await manager.isLoggedIn(sessionId))) {
    sendError(reply, 401, "未登录");
    return null;
  }
  return manager.getOrCreate(sessionId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function responseText(response: {
  body: Buffer;
  headers: Record<string, string>;
}): string {
  return decodeBuffer(response.body, response.headers["content-type"]);
}

/**
 * 计算选中概率（任务 016 口径）：`余量 ÷（已选人数 + 1）`。
 *
 * 容量 ≤0 → 0；直选式有余量为 1；志愿式缓存未刷新已选人数（enrolled ≤0）时
 * 用 `capacity - remaining` 回退估算已选人数（任务 014 s3）。结果 clamp 到 0–1，
 * 分母至少为 1，保证无 NaN/Infinity。与 `plans/analysis.ts`、前端逐字一致。
 */
export function selectionProbability(course: {
  capacity: number;
  remaining: number;
  enrolled: number;
  selection_mode: string;
}): number {
  if (course.capacity <= 0) {
    return 0;
  }
  if (course.selection_mode.includes("直选")) {
    return course.remaining > 0 ? 1.0 : 0.0;
  }
  const enrolled =
    course.enrolled > 0
      ? course.enrolled
      : Math.max(0, course.capacity - course.remaining);
  const ratio = course.remaining / (enrolled + 1);
  return Math.max(0.0, Math.min(1.0, ratio));
}

/** 时间段是否与已有课表存在真实重叠。 */
function hasConflict(
  course: { time_slots: Array<{ weekday: number; start_period: number; duration: number }> },
  schedule: Array<{
    time_slots: Array<{ weekday: number; start_period: number; duration: number }>;
  }>,
): boolean {
  for (const scheduled of schedule) {
    for (const slotA of course.time_slots) {
      for (const slotB of scheduled.time_slots) {
        if (slotA.weekday !== slotB.weekday) {
          continue;
        }
        const endA = slotA.start_period + slotA.duration;
        const endB = slotB.start_period + slotB.duration;
        if (!(endA <= slotB.start_period || endB <= slotA.start_period)) {
          return true;
        }
      }
    }
  }
  return false;
}

// ── 选课流程（与调试端点和路由共用） ─────────────────────────

/** 从选课主页面读取 `tokenValue`；失败返回空串。 */
export async function fetchTokenValue(
  client: ScraperClient,
  baseUrl: string = settings.jwBaseUrl,
): Promise<string> {
  try {
    const response = await client.fetch(
      `${baseUrl}/student/courseSelect/selectCourse/index`,
    );
    const $ = cheerio.load(responseText(response));
    const value = $("#tokenValue").attr("value");
    return value ? String(value) : "";
  } catch {
    return "";
  }
}

/** 从自由选课页面读取 `fajhh`（方案计划号）；失败返回空串。 */
export async function fetchFajhh(
  client: ScraperClient,
  baseUrl: string = settings.jwBaseUrl,
): Promise<string> {
  try {
    const response = await client.fetch(
      `${baseUrl}/student/courseSelect/freeCourse/index`,
    );
    const $ = cheerio.load(responseText(response));
    const value = $('input[name="fajhh"]').attr("value");
    return value ? String(value) : "";
  } catch {
    return "";
  }
}

export interface SelectionResultInfo {
  message: string;
  success: boolean;
  detail?: string;
}

export interface ExtractSelectionOptions {
  baseUrl?: string;
  pollAttempts?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 解析 `waitingfor` 返回的"处理中"页面：提取 `redisKey` 并轮询
 * `/selectResult/query`；超时返回"处理中"文案。
 */
export async function extractSelectionResult(
  html: string,
  client: ScraperClient,
  options: ExtractSelectionOptions = {},
): Promise<SelectionResultInfo> {
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const pollAttempts = options.pollAttempts ?? 15;
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const $ = cheerio.load(html);
  let redisKey = "";
  $("script").each((_index, script) => {
    const text = $(script).text();
    const match = /var\s+redisKey\s*=\s*"([^"]+)"/u.exec(text);
    if (match) {
      redisKey = match[1] ?? "";
      return false;
    }
    return undefined;
  });

  if (!redisKey) {
    const body = ($("body").text() || $.root().text())
      .replace(/\s+/gu, " ")
      .trim();
    return {
      message: body.slice(0, 300),
      success: false,
      detail: body.slice(0, 500),
    };
  }

  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    await sleep(pollIntervalMs);
    try {
      const queryResponse = await client.fetch(
        `${baseUrl}/student/courseSelect/selectResult/query`,
        {
          method: "POST",
          body: new URLSearchParams({
            kcNum: "1",
            redisKey,
          }).toString(),
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
          },
        },
      );
      const data: unknown = JSON.parse(responseText(queryResponse));
      const results = isRecord(data) && Array.isArray(data.result)
        ? data.result
        : [];
      for (const entry of results) {
        const text = String(entry);
        if (!text.includes(":")) {
          continue;
        }
        const message = text.slice(text.indexOf(":") + 1);
        if (message) {
          const success =
            message.includes("选课成功") &&
            !message.includes("冲突") &&
            !message.includes("失败");
          return {
            message: message.trim(),
            success,
            detail: message.trim(),
          };
        }
      }
      if (isRecord(data) && data.isFinish) {
        break;
      }
    } catch {
      // 单次轮询失败继续。
    }
  }

  return {
    message: "选课已提交，系统正在处理中",
    success: false,
    detail: "轮询超时",
  };
}

export interface SingleSelectOptions extends ExtractSelectionOptions {
  inputCode?: string;
  dealType?: string;
}

/**
 * 执行单门课程完整选课流程：
 * 获取 tokenValue → checkInputCodeAndSubmit → waitingfor → 解析结果。
 */
export async function doSingleSelect(
  client: ScraperClient,
  courseCode: string,
  seqCode: string,
  fajhh: string,
  options: SingleSelectOptions = {},
): Promise<SingleSelectResult> {
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const inputCode = options.inputCode ?? "";
  const dealType = options.dealType ?? "5";

  try {
    const tokenValue = await fetchTokenValue(client, baseUrl);
    if (!tokenValue) {
      return {
        course_code: courseCode,
        seq_code: seqCode,
        success: false,
        message: "无法获取 tokenValue，请确保已登录",
        need_captcha: false,
      };
    }

    const formData = new URLSearchParams({
      dealType,
      kcIds: `${courseCode}_${seqCode}`,
      kcms: "",
      fajhh,
      fj: "",
      sj: "0_0",
    });
    const paramsStr = formData.toString();
    const checkBody =
      `${paramsStr}&inputCode=${inputCode}&tokenValue=${tokenValue}`;

    const checkHeaders = {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json, text/javascript, */*; q=0.01",
      Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
    };

    const checkResponse = await client.fetch(
      `${baseUrl}/student/courseSelect/selectCourse/checkInputCodeAndSubmit`,
      { method: "POST", body: checkBody, headers: checkHeaders },
    );
    const checkText = responseText(checkResponse);
    const checkResult: unknown = JSON.parse(checkText);
    const result = isRecord(checkResult)
      ? String(checkResult.result ?? "")
      : String(checkResult);

    if (result.includes("/logout")) {
      return {
        course_code: courseCode,
        seq_code: seqCode,
        success: false,
        message: "会话已过期，请重新登录",
        need_captcha: false,
      };
    }
    if (result.includes("验证码")) {
      return {
        course_code: courseCode,
        seq_code: seqCode,
        success: false,
        message: "需要验证码",
        need_captcha: true,
      };
    }
    if (result !== "ok") {
      return {
        course_code: courseCode,
        seq_code: seqCode,
        success: false,
        message: result || "选课验证失败",
        need_captcha: false,
      };
    }

    // 原版会用响应中的新 token 覆盖变量，但 `waitingfor` 只发送 formData，
    // 这里保留注释说明该字段未参与提交。
    const submitHeaders = {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
      Accept: "application/json, text/javascript, */*; q=0.01",
      Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
    };
    // 与原版一致：waitingfor 使用表单 data 再次编码。
    const submitResponse = await client.fetch(
      `${baseUrl}/student/courseSelect/selectCourses/waitingfor`,
      { method: "POST", body: paramsStr, headers: submitHeaders },
    );
    const contentType = submitResponse.headers["content-type"] ?? "";

    if (submitResponse.statusCode === 200 || submitResponse.statusCode === 302) {
      if (contentType.includes("json")) {
        let submitResult: unknown = {};
        try {
          submitResult = JSON.parse(responseText(submitResponse));
        } catch {
          submitResult = {};
        }
        if (isRecord(submitResult)) {
          const message = String(
            submitResult.result ?? submitResult.message ?? "",
          );
          if (message === "ok") {
            return {
              course_code: courseCode,
              seq_code: seqCode,
              success: true,
              message: "选课成功",
              need_captcha: false,
            };
          }
          return {
            course_code: courseCode,
            seq_code: seqCode,
            success: false,
            message: message || "选课失败",
            need_captcha: false,
          };
        }
      }

      const info = await extractSelectionResult(
        responseText(submitResponse),
        client,
        options,
      );
      return {
        course_code: courseCode,
        seq_code: seqCode,
        success: info.success,
        message: info.message,
        need_captcha: false,
      };
    }

    return {
      course_code: courseCode,
      seq_code: seqCode,
      success: false,
      message: `选课提交失败 (HTTP ${submitResponse.statusCode})`,
      need_captcha: false,
    };
  } catch (error) {
    return {
      course_code: courseCode,
      seq_code: seqCode,
      success: false,
      message: errorMessage(error),
      need_captcha: false,
    };
  }
}

// ── 路由 ─────────────────────────────────────────────────────

export const courseRoutes: FastifyPluginAsync<CourseRoutesOptions> = async (
  app,
  options,
) => {
  const manager = options.manager ?? clientManager;
  const cache = options.cache ?? courseCache;
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const filterOptions =
    options.filterOptions ?? new FilterOptionsProvider({ manager, baseUrl });

  app.get("/courses", async (request, reply) => {
    // 与 FastAPI 一致：参数校验先于处理器内的登录检查。
    const query = coursesQuerySchema.parse(request.query) as CoursesQuery;

    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    try {
      const filters: CourseScraperFilters = {};
      if (query.keyword) {
        filters.keyword = query.keyword;
      }
      if (query.campus) {
        filters.campus = query.campus;
      }
      if (query.teacher) {
        filters.teacher = query.teacher;
      }
      if (query.department) {
        filters.department = query.department;
      }
      if (query.course_category) {
        filters.course_category = query.course_category;
      }
      if (query.my_major) {
        filters.my_major = query.my_major;
      }

      let courses = await fetchAvailableCourses(client, {
        mode: query.mode ?? "free",
        filters,
        cache,
        baseUrl,
      });

      if (query.hide_conflict) {
        try {
          const schedule = await fetchUserSchedule(client, { baseUrl });
          courses = courses.filter(
            (course) => !hasConflict(course, schedule),
          );
        } catch {
          // 冲突过滤失败时保留原列表（与 Python 兜底一致）。
        }
      }

      for (const course of courses) {
        course.selection_probability = selectionProbability(course);
      }

      const probMin = query.prob_min ?? 0.0;
      const probMax = query.prob_max ?? 1.0;
      courses = courses.filter(
        (course) =>
          probMin <= course.selection_probability &&
          course.selection_probability <= probMax,
      );

      const sortBy = query.sort_by ?? "default";
      if (sortBy === "probability_desc") {
        courses.sort(
          (a, b) => b.selection_probability - a.selection_probability,
        );
      } else if (sortBy === "probability_asc") {
        courses.sort(
          (a, b) => a.selection_probability - b.selection_probability,
        );
      }

      const page = query.page ?? 1;
      const pageSize = query.page_size ?? 50;
      const total = courses.length;
      const start = (page - 1) * pageSize;
      const pageItems = courses.slice(start, start + pageSize);

      if (!query.skip_enrollments) {
        await batchFetchEnrollments(client, pageItems, null, { baseUrl });
      }

      for (const course of pageItems) {
        course.selection_probability = selectionProbability(course);
      }
      if (sortBy === "probability_desc") {
        pageItems.sort(
          (a, b) => b.selection_probability - a.selection_probability,
        );
      } else if (sortBy === "probability_asc") {
        pageItems.sort(
          (a, b) => a.selection_probability - b.selection_probability,
        );
      }

      return {
        success: true,
        data: {
          items: pageItems,
          total,
          page,
          page_size: pageSize,
        },
      };
    } catch (error) {
      request.log.error({ err: error }, "fetch courses failed");
      return sendError(
        reply,
        502,
        "课程数据获取失败，教务系统暂时无法访问",
      );
    }
  });

  app.post("/courses/refresh-enrollments", async (request, reply) => {
    const body = refreshEnrollmentRequestSchema.parse(
      request.body,
    ) as RefreshEnrollmentRequest;

    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    // 刷新人数前确保使用当前学期；缺失时单飞抓一次课程列表推断。
    const planCode = await ensureCachedPlanCode(client, cache, { baseUrl });
    const targets: EnrollmentTarget[] = body.courses.map((course) => ({
      course_code: course.course_code,
      seq_code: course.seq_code,
    }));

    // 只能用响应流判断客户端是否断开：POST 请求体读完后 `request.raw`
    // 的状态不再代表连接，误判会让循环在第一门课前直接退出。
    const result = await refreshEnrollments(client, targets, {
      concurrency: settings.enrollmentRefreshConcurrency,
      planCode,
      baseUrl,
      shouldStop: () => reply.raw.destroyed,
    });

    const updates: EnrollmentUpdate[] = [];
    for (const target of targets) {
      if (typeof target.enrolled === "number") {
        updates.push({
          course_code: target.course_code,
          seq_code: target.seq_code,
          enrolled: target.enrolled,
        });
      }
    }

    request.log.info(
      {
        requested: body.courses.length,
        updated: result.updated,
        failed: result.failed,
        planCode,
      },
      "refresh enrollments done",
    );
    return {
      success: true,
      data: {
        updates,
        updated: result.updated,
        failed: result.failed,
        updated_at: Date.now(),
      },
    };
  });

  app.get("/courses/filters", async (request, reply) => {
    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }
    void client;
    try {
      const data = await filterOptions.get(request);
      return { success: true, data };
    } catch (error) {
      request.log.error({ err: error }, "get course filters failed");
      return sendError(reply, 502, "筛选选项获取失败");
    }
  });

  app.get("/courses/majors", async (request, reply) => {
    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    try {
      const allCourses = [];
      for (const mode of ["free", "plan", "depart", "school"] as const) {
        const cached = await cache.get(mode);
        if (cached) {
          allCourses.push(...cached);
        }
      }

      if (allCourses.length === 0) {
        const courses = await fetchAvailableCourses(client, {
          mode: "free",
          forceRefresh: false,
          cache,
          baseUrl,
          // 仅为提取专业，避免触发全量刷新人数。
          refreshEnrollments: false,
        });
        allCourses.push(...courses);
      }

      return {
        success: true,
        data: extractMajorsFromCourses(allCourses),
      };
    } catch (error) {
      request.log.error({ err: error }, "extract majors failed");
      return sendError(reply, 502, "专业列表获取失败");
    }
  });

  app.get<{ Querystring: { mode?: string } }>(
    "/courses/cache",
    async (request, reply) => {
      const client = await requireClient(request, reply, manager);
      if (!client) {
        return reply;
      }
      void client;
      const mode = request.query.mode;
      if (mode) {
        return { success: true, data: await cache.info(mode) };
      }
      return { success: true, data: await cache.allInfo() };
    },
  );

  app.delete<{ Querystring: { mode?: string } }>(
    "/courses/cache",
    async (request, reply) => {
      const client = await requireClient(request, reply, manager);
      if (!client) {
        return reply;
      }
      void client;
      const mode = request.query.mode;
      const deleted = await cache.delete(mode);
      return {
        success: true,
        data: { deleted, mode: mode || "all" },
      };
    },
  );

  app.patch("/courses/cache/enrollments", async (request, reply) => {
    const body = enrollmentCachePatchSchema.parse(request.body);

    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }
    void client;
    const updated = await cache.updateEnrollments(body.courses);
    return { success: true, data: { updated } };
  });

  app.get("/courses/select/captcha", async (request, reply) => {
    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    try {
      const response = await client.fetch(
        `${baseUrl}/student/courseSelect/selectCourse/getYzmPic`,
        {
          method: "GET",
          headers: {
            Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
          },
          timeoutMs: 15_000,
        },
      );
      const base64 = response.body.toString("base64");
      return {
        success: true,
        data: { captcha: `data:image/png;base64,${base64}` },
      };
    } catch (error) {
      request.log.error({ err: error }, "fetch captcha failed");
      return sendError(reply, 502, "验证码获取失败");
    }
  });

  app.get<{ Params: { course_code: string } }>(
    "/courses/:course_code",
    async (request, reply) => {
      const client = await requireClient(request, reply, manager);
      if (!client) {
        return reply;
      }

      try {
        const courses = await fetchAvailableCourses(client, {
          cache,
          baseUrl,
          // 单门详情只读缓存/抓取列表，不触发全量刷新人数。
          refreshEnrollments: false,
        });
        const course = courses.find(
          (item) => item.course_code === request.params.course_code,
        );
        if (course) {
          return { success: true, data: course };
        }
        return sendError(
          reply,
          404,
          `未找到课程: ${request.params.course_code}`,
        );
      } catch (error) {
        request.log.error({ err: error }, "fetch course detail failed");
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }
    },
  );

  app.post("/courses/select", async (request, reply) => {
    const body = selectCourseRequestSchema.parse(
      request.body,
    ) as SelectCourseRequest;

    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    try {
      const fajhh = body.fajhh || (await fetchFajhh(client, baseUrl));
      const result = await doSingleSelect(
        client,
        body.course_code,
        body.seq_code,
        fajhh,
        {
          baseUrl,
          inputCode: body.input_code,
          dealType: body.deal_type || "5",
        },
      );
      if (result.success) {
        return { success: true, data: { message: result.message } };
      }
      return { success: false, error: result.message };
    } catch (error) {
      request.log.error({ err: error }, "course select failed");
      return sendError(reply, 502, `选课请求失败: ${errorMessage(error)}`);
    }
  });

  app.post("/courses/select-batch", async (request, reply) => {
    const body = batchSelectCourseRequestSchema.parse(
      request.body,
    ) as BatchSelectCourseRequest;

    const client = await requireClient(request, reply, manager);
    if (!client) {
      return reply;
    }

    try {
      const fajhh = await fetchFajhh(client, baseUrl);
      const results: SingleSelectResult[] = [];
      for (const item of body.courses) {
        results.push(
          await doSingleSelect(
            client,
            item.course_code,
            item.seq_code,
            fajhh,
            {
              baseUrl,
              inputCode: body.input_code,
              dealType: body.deal_type || "5",
            },
          ),
        );
      }

      const successCount = results.filter((result) => result.success).length;
      const needCaptchaCount = results.filter(
        (result) => result.need_captcha,
      ).length;
      return {
        success: true,
        data: {
          results,
          summary: {
            total: results.length,
            success: successCount,
            need_captcha: needCaptchaCount,
            failed:
              results.length - successCount - needCaptchaCount,
          },
        },
      };
    } catch (error) {
      request.log.error({ err: error }, "batch select failed");
      return sendError(
        reply,
        502,
        `批量选课请求失败: ${errorMessage(error)}`,
      );
    }
  });
};
