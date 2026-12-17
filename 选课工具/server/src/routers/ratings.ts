/**
 * 教师评价数据 API。
 *
 * 对齐原 Python `routers/ratings.py`：
 *
 * - `GET /ratings/status` — 是否启用、数据版本、统计与导入时间。
 * - `POST /ratings/import` — multipart 上传 zip，校验并原子安装。
 * - `POST /ratings/toggle` — body `{"enabled": true}`。
 * - `DELETE /ratings/data` — 删除本机导入的数据。
 * - `GET /ratings/teachers?q=&limit=&offset=` — 教师搜索。
 * - `GET /ratings/teachers/detail?key=&limit=&offset=` — 教师档案 + 评价分页。
 * - `GET /ratings/courses?q=&limit=&offset=` — 课程搜索。
 * - `GET /ratings/courses/detail?key=&limit=&offset=` — 课程档案 + 评价分页。
 * - `POST /ratings/resolve` — 单条课程匹配（返回摘要与方法，不含明细）。
 * - `POST /ratings/resolve-batch` — 课程列表页批量匹配。
 *
 * `key` 含 `|`，统一走查询参数。响应统一 `{success, data, error}`；评价数据未
 * 启用或无数据时搜索返回空列表、匹配返回 `matched=false`，不抛异常。不返回
 * 原始文件、本机路径或评价者身份；课程摘要不返回考勤分布。
 */

import type { FastifyPluginAsync, FastifyReply } from "fastify";

import { settings } from "../config.js";
import {
  asInteger,
  asNumber,
  asObject,
  isPlainObject,
  listLength,
  stringOrEmpty,
  intOrDefault,
  type JsonObject,
  type RatingsData,
} from "../ratings/loader.js";
import * as matcher from "../ratings/matcher.js";
import { normCourseName } from "../ratings/normalize.js";
import {
  getStore,
  RatingsImportError,
  type RatingsStore,
} from "../ratings/store.js";
import {
  ratingsResolveBatchRequestSchema,
  ratingsResolveRequestSchema,
  ratingsToggleRequestSchema,
  type RatingsStatus,
} from "../models/schemas.js";

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

export interface RatingsRoutesOptions {
  store?: RatingsStore;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ success: false, error: message });
}

function pageArgs(
  limitValue: unknown,
  offsetValue: unknown,
): { limit: number; offset: number } | null {
  const rawLimit = queryInteger(limitValue, DEFAULT_LIMIT);
  const rawOffset = queryInteger(offsetValue, 0);
  if (rawLimit === null || rawOffset === null) {
    return null;
  }
  return {
    limit: Math.max(1, Math.min(rawLimit, MAX_LIMIT)),
    offset: Math.max(0, rawOffset),
  };
}

function queryInteger(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const text = Array.isArray(value)
    ? String(value[0] ?? "")
    : String(value);
  const trimmed = text.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : null;
}

function queryString(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return fallback;
}

// ── 脱敏展示 ─────────────────────────────────────────────────

function statsOf(profile: JsonObject): JsonObject {
  return asObject(profile.stats) ?? {};
}

function distribution(value: unknown): Record<string, number> {
  const source = asObject(value);
  if (!source) {
    return {};
  }
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(source)) {
    const count = asInteger(raw);
    if (count !== null) {
      result[key] = count;
    }
  }
  return result;
}

function distributions(stats: JsonObject): {
  rate_dist: Record<string, number>;
  check_dist: Record<string, number>;
  score_dist: Record<string, number>;
  exam_dist: Record<string, number>;
} {
  return {
    rate_dist: distribution(stats.rate_dist),
    check_dist: distribution(stats.check_dist),
    score_dist: distribution(stats.score_dist),
    exam_dist: distribution(stats.exam_dist),
  };
}

function teacherSummary(profile: JsonObject): Record<string, unknown> {
  const stats = statsOf(profile);
  let courseCount = asInteger(stats.course_count);
  if (courseCount === null) {
    courseCount = listLength(profile.course_ids);
  }
  return {
    key: stringOrEmpty(profile.key),
    name: stringOrEmpty(profile.name),
    college: stringOrEmpty(profile.college),
    same_name_group: stringOrEmpty(profile.same_name_group),
    avg_rate: asNumber(stats.avg_rate),
    evaluation_count: intOrDefault(
      stats.evaluation_count,
      listLength(profile.evaluation_ids),
    ),
    course_count: courseCount,
    check_dist: distribution(stats.check_dist),
    score_dist: distribution(stats.score_dist),
    exam_dist: distribution(stats.exam_dist),
  };
}

function courseSummary(profile: JsonObject): Record<string, unknown> {
  const stats = statsOf(profile);
  return {
    key: stringOrEmpty(profile.key),
    display_name: stringOrEmpty(profile.display_name),
    avg_rate: asNumber(stats.avg_rate),
    evaluation_count: intOrDefault(
      stats.evaluation_count,
      listLength(profile.evaluation_ids),
    ),
    course_count: intOrDefault(
      stats.course_count,
      listLength(profile.course_ids),
    ),
    teacher_count: listLength(profile.teachers),
  };
}

function evaluationItem(evaluation: JsonObject): Record<string, unknown> {
  return {
    id: stringOrEmpty(evaluation.id),
    course_id: stringOrEmpty(evaluation.course_id),
    course_name: stringOrEmpty(evaluation.course_name),
    rate: asNumber(evaluation.rate),
    check_probability: asInteger(evaluation.check_probability),
    score: asInteger(evaluation.score),
    exam_method: asInteger(evaluation.exam_method),
    description: stringOrEmpty(evaluation.description),
    created_at:
      typeof evaluation.created_at === "string"
        ? evaluation.created_at
        : null,
    joint_course: Boolean(evaluation.joint_course),
  };
}

function evaluationPage(
  evaluations: JsonObject[],
  limit: number,
  offset: number,
): Record<string, unknown> {
  const ordered = [...evaluations].sort((left, right) => {
    const leftCreated = stringOrEmpty(left.created_at);
    const rightCreated = stringOrEmpty(right.created_at);
    if (leftCreated !== rightCreated) {
      return leftCreated < rightCreated ? 1 : -1;
    }
    const leftId = stringOrEmpty(left.id);
    const rightId = stringOrEmpty(right.id);
    if (leftId !== rightId) {
      return leftId < rightId ? 1 : -1;
    }
    return 0;
  });
  return {
    items: ordered
      .slice(offset, offset + limit)
      .map((evaluation) => evaluationItem(evaluation)),
    total: ordered.length,
    limit,
    offset,
  };
}

function profileEvaluations(
  data: RatingsData,
  profile: JsonObject,
  index: Map<string, JsonObject[]>,
): JsonObject[] {
  const ids = profile.evaluation_ids;
  if (Array.isArray(ids) && ids.length > 0) {
    const resolved: JsonObject[] = [];
    for (const id of ids) {
      if (typeof id !== "string") {
        continue;
      }
      const evaluation = data.evals_by_id.get(id);
      if (evaluation) {
        resolved.push(evaluation);
      }
    }
    if (resolved.length > 0) {
      return resolved;
    }
  }

  const key = profile.key;
  if (typeof key === "string") {
    return [...(index.get(key) ?? [])];
  }
  return [];
}

// ── 搜索 ─────────────────────────────────────────────────────

function teacherMatches(profile: JsonObject, needle: string): boolean {
  if (!needle) {
    return true;
  }
  const fields: unknown[] = [
    profile.name,
    profile.college,
    profile.same_name_group,
  ];
  if (Array.isArray(profile.aliases)) {
    fields.push(...profile.aliases);
  }
  return fields.some(
    (field) =>
      typeof field === "string" &&
      field.length > 0 &&
      field.toLowerCase().includes(needle),
  );
}

function courseMatches(
  profile: JsonObject,
  needle: string,
  needleNorm: string,
): boolean {
  if (!needle) {
    return true;
  }
  const key = stringOrEmpty(profile.key);
  if (needleNorm && key.includes(needleNorm)) {
    return true;
  }
  for (const field of ["display_name", "base_name"] as const) {
    const value = stringOrEmpty(profile[field]).toLowerCase();
    if (value && value.includes(needle)) {
      return true;
    }
  }
  return false;
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function teacherSearchComparator(
  left: JsonObject,
  right: JsonObject,
): number {
  const leftCount = intOrDefault(statsOf(left).evaluation_count, 0);
  const rightCount = intOrDefault(statsOf(right).evaluation_count, 0);
  if (leftCount !== rightCount) {
    return rightCount - leftCount;
  }
  const byName = compareStrings(
    stringOrEmpty(left.name),
    stringOrEmpty(right.name),
  );
  if (byName !== 0) {
    return byName;
  }
  return compareStrings(stringOrEmpty(left.key), stringOrEmpty(right.key));
}

function courseSearchComparator(
  left: JsonObject,
  right: JsonObject,
): number {
  const leftCount = intOrDefault(statsOf(left).evaluation_count, 0);
  const rightCount = intOrDefault(statsOf(right).evaluation_count, 0);
  if (leftCount !== rightCount) {
    return rightCount - leftCount;
  }
  return compareStrings(stringOrEmpty(left.key), stringOrEmpty(right.key));
}

// ── 匹配结果 ─────────────────────────────────────────────────

function resolvedPayload(
  data: RatingsData | null,
  courseName: string,
  teacher: string,
  department: string,
): Record<string, unknown> {
  const result = matcher.resolve(data, courseName, teacher, department);
  return {
    matched: result.matched,
    teacher: result.teacher === null ? null : teacherSummary(result.teacher),
    course: result.course === null ? null : courseSummary(result.course),
    match: {
      teacher_method: result.teacher_method,
      course_method: result.course_method,
    },
  };
}

// ── 路由 ──────────────────────────────────────────────────────

export const ratingsRoutes: FastifyPluginAsync<RatingsRoutesOptions> = async (
  app,
  options,
) => {
  const store = options.store ?? getStore();

  app.get("/ratings/status", async () => {
    const status: RatingsStatus = await store.status();
    return { success: true, data: status };
  });

  app.post("/ratings/import", async (request, reply) => {
    const maxMb = Math.max(1, Math.trunc(settings.ratingsMaxZipMb));
    const maxBytes = maxMb * 1024 * 1024;

    let file: Awaited<ReturnType<typeof request.file>>;
    try {
      // 只放大本接口的单文件上限；multipart 插件全局默认 fileSize 等于
      // Fastify bodyLimit（1 MB），不改全局配置，避免影响其他接口。
      file = await request.file({ limits: { fileSize: maxBytes } });
    } catch (error) {
      request.log.warn({ err: error }, "ratings import multipart error");
      return sendError(reply, 400, "缺少上传文件");
    }
    if (!file) {
      return sendError(reply, 400, "缺少上传文件");
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    try {
      for await (const chunk of file.file) {
        const buffer = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk);
        total += buffer.length;
        if (total > maxBytes) {
          tooLarge = true;
          break;
        }
        chunks.push(buffer);
      }
    } catch (error) {
      request.log.warn({ err: error }, "ratings import read failed");
      return sendError(reply, 400, "上传文件读取失败");
    }

    if (file.file.truncated) {
      // 上传被 multipart 的 fileSize 限制截断，缓冲区不完整，不能交给 importZip。
      return sendError(
        reply,
        413,
        `zip 超过大小限制（${maxMb} MB）`,
      );
    }
    if (tooLarge) {
      return sendError(
        reply,
        413,
        `zip 超过大小限制（${maxMb} MB）`,
      );
    }
    if (total === 0) {
      return sendError(reply, 400, "上传文件为空");
    }

    try {
      const status = await store.importZip(Buffer.concat(chunks));
      return { success: true, data: status };
    } catch (error) {
      if (error instanceof RatingsImportError) {
        return sendError(reply, 400, error.message);
      }
      request.log.error({ err: error }, "ratings import failed");
      return sendError(reply, 500, "服务器内部错误");
    }
  });

  app.post("/ratings/toggle", async (request, reply) => {
    const parsed = ratingsToggleRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    try {
      const status = await store.setEnabled(parsed.data.enabled);
      return { success: true, data: status };
    } catch (error) {
      if (error instanceof RatingsImportError) {
        return sendError(reply, 400, error.message);
      }
      throw error;
    }
  });

  app.delete("/ratings/data", async () => {
    const status = await store.delete();
    return { success: true, data: status };
  });

  app.get<{
    Querystring: { q?: string; limit?: string; offset?: string };
  }>("/ratings/teachers", async (request, reply) => {
    const page = pageArgs(request.query.limit, request.query.offset);
    if (!page) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const { limit, offset } = page;

    const data = await store.getData();
    if (data === null) {
      return {
        success: true,
        data: { items: [], total: 0, limit, offset },
      };
    }

    const needle = queryString(request.query.q).trim().toLowerCase();
    const matched = data.teachers.filter((profile) =>
      teacherMatches(profile, needle),
    );
    matched.sort(teacherSearchComparator);

    return {
      success: true,
      data: {
        items: matched
          .slice(offset, offset + limit)
          .map((profile) => teacherSummary(profile)),
        total: matched.length,
        limit,
        offset,
      },
    };
  });

  app.get<{
    Querystring: { q?: string; limit?: string; offset?: string };
  }>("/ratings/courses", async (request, reply) => {
    const page = pageArgs(request.query.limit, request.query.offset);
    if (!page) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const { limit, offset } = page;

    const data = await store.getData();
    if (data === null) {
      return {
        success: true,
        data: { items: [], total: 0, limit, offset },
      };
    }

    const rawQuery = queryString(request.query.q);
    const needle = rawQuery.trim().toLowerCase();
    const needleNorm = normCourseName(rawQuery.trim());
    const matched = data.courses.filter((profile) =>
      courseMatches(profile, needle, needleNorm),
    );
    matched.sort(courseSearchComparator);

    return {
      success: true,
      data: {
        items: matched
          .slice(offset, offset + limit)
          .map((profile) => courseSummary(profile)),
        total: matched.length,
        limit,
        offset,
      },
    };
  });

  app.get<{
    Querystring: { key?: string; limit?: string; offset?: string };
  }>("/ratings/teachers/detail", async (request, reply) => {
    const key = request.query.key;
    if (typeof key !== "string") {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const page = pageArgs(request.query.limit, request.query.offset);
    if (!page) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const { limit, offset } = page;

    const data = await store.getData();
    if (data === null) {
      return sendError(reply, 404, "评价数据未启用");
    }
    const profile = data.teachers_by_key.get(key);
    if (!profile) {
      return sendError(reply, 404, "未找到该教师");
    }

    const stats = statsOf(profile);
    const evaluations = profileEvaluations(
      data,
      profile,
      data.evals_by_teacher_key,
    );
    const courses = Array.isArray(profile.courses)
      ? profile.courses
          .filter(isPlainObject)
          .map((course) => ({
            id: stringOrEmpty(course.id),
            name: stringOrEmpty(course.name),
            campus: stringOrEmpty(course.campus),
            category: asInteger(course.category),
            rate: asNumber(course.rate),
          }))
      : [];

    return {
      success: true,
      data: {
        key: stringOrEmpty(profile.key),
        name: stringOrEmpty(profile.name),
        college: stringOrEmpty(profile.college),
        same_name_group: stringOrEmpty(profile.same_name_group),
        aliases: Array.isArray(profile.aliases)
          ? profile.aliases.filter(
              (alias): alias is string => typeof alias === "string",
            )
          : [],
        avg_rate: asNumber(stats.avg_rate),
        evaluation_count: intOrDefault(
          stats.evaluation_count,
          evaluations.length,
        ),
        course_count: intOrDefault(stats.course_count, courses.length),
        stats: distributions(stats),
        courses,
        evaluations: evaluationPage(evaluations, limit, offset),
      },
    };
  });

  app.get<{
    Querystring: { key?: string; limit?: string; offset?: string };
  }>("/ratings/courses/detail", async (request, reply) => {
    const key = request.query.key;
    if (typeof key !== "string") {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const page = pageArgs(request.query.limit, request.query.offset);
    if (!page) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const { limit, offset } = page;

    const data = await store.getData();
    if (data === null) {
      return sendError(reply, 404, "评价数据未启用");
    }
    const profile = data.courses_by_key.get(key);
    if (!profile) {
      return sendError(reply, 404, "未找到该课程");
    }

    const stats = statsOf(profile);
    const evaluations = profileEvaluations(
      data,
      profile,
      data.evals_by_course_key,
    );
    const teachers = Array.isArray(profile.teachers)
      ? profile.teachers
          .filter(isPlainObject)
          .map((teacher) => ({
            key: stringOrEmpty(teacher.key),
            name: stringOrEmpty(teacher.name),
            college: stringOrEmpty(teacher.college),
          }))
      : [];

    return {
      success: true,
      data: {
        key: stringOrEmpty(profile.key),
        display_name: stringOrEmpty(profile.display_name),
        base_name: stringOrEmpty(profile.base_name),
        course_count: intOrDefault(
          stats.course_count,
          listLength(profile.course_ids),
        ),
        teacher_count: teachers.length,
        teachers,
        campuses: Array.isArray(profile.campuses)
          ? profile.campuses.filter(
              (campus): campus is string => typeof campus === "string",
            )
          : [],
        categories: Array.isArray(profile.categories)
          ? profile.categories.filter(
              (category): category is number =>
                typeof category === "number" &&
                Number.isInteger(category),
            )
          : [],
        avg_rate: asNumber(stats.avg_rate),
        evaluation_count: intOrDefault(
          stats.evaluation_count,
          evaluations.length,
        ),
        stats: distributions(stats),
        evaluations: evaluationPage(evaluations, limit, offset),
      },
    };
  });

  app.post("/ratings/resolve", async (request, reply) => {
    const parsed = ratingsResolveRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const data = await store.getData();
    return {
      success: true,
      data: resolvedPayload(
        data,
        parsed.data.course_name,
        parsed.data.teacher,
        parsed.data.department,
      ),
    };
  });

  app.post("/ratings/resolve-batch", async (request, reply) => {
    const parsed = ratingsResolveBatchRequestSchema.safeParse(
      request.body,
    );
    if (!parsed.success) {
      return sendError(reply, 422, "请求参数校验失败");
    }
    const data = await store.getData();
    const items = parsed.data.items.map((item) => ({
      course_code: item.course_code,
      seq_code: item.seq_code,
      ...resolvedPayload(
        data,
        item.course_name,
        item.teacher,
        item.department,
      ),
    }));
    return { success: true, data: { items } };
  });
};
