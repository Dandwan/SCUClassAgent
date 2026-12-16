/**
 * 模拟课表（计划）API 路由（移植自 `backend/routers/plans.py`）。
 *
 * 提供计划 CRUD、课程项增删改、设置读写、首次进入「当前课表」预置、分析、
 * 统计图周序列、只读预览、批量增删/替换、指标、通用优化与版本历史/回滚。
 * 计划数据按 `X-Client-Id`（缺失回退签名 `sid`）隔离，持久化在项目外运行目录。
 *
 * 响应统一沿用 `{success, data, error}`；错误码：
 * - 400 请求参数无效（如空 patch）
 * - 401 需要登录（仅涉及教务数据的操作）
 * - 404 计划或课程项/版本不存在
 * - 409 重复课程
 * - 422 课程无法解析或资格不可选且未强制
 * - 502 教务数据获取失败
 *
 * 分析端点直接 `await` 分片分析（内部让出事件循环），不阻塞其它请求。
 */

import { z } from "zod";
import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";

import { settings } from "../config.js";
import { errorMessage } from "../lib/errors.js";
import {
  optimizeRequestSchema,
  planCreateRequestSchema,
  planItemAddRequestSchema,
  planItemsBatchRequestSchema,
  planItemPatchRequestSchema,
  planItemReplaceRequestSchema,
  planPreviewRequestSchema,
  planRenameRequestSchema,
  planSettingsSchema,
  type OptimizeRequest,
  type Plan,
  type PlanCreateRequest,
  type PlanItem,
  type PlanItemAddRequest,
  type PlanItemsBatchRequest,
  type PlanItemPatchRequest,
  type PlanItemReplaceRequest,
  type PlanPreviewRequest,
  type PlanRenameRequest,
  type PlanSettings,
  type ScheduleCourse,
} from "../models/schemas.js";
import { buildPlanSeries } from "../plans/series.js";
import {
  resolvePlanItem as defaultResolvePlanItem,
  scheduleCourseToItem,
  scheduleItems as defaultScheduleItems,
} from "../plans/courseResolver.js";
import { applyEligibility, evaluateItem } from "../plans/eligibility.js";
import {
  type PlanStore,
  getStore,
  PlanNotFoundError,
  VersionNotFoundError,
  DuplicateItemError,
  ItemNotFoundError,
} from "../plans/store.js";
import {
  PlanTools,
  CourseResolutionError,
  IneligibleItemError,
  LoginRequiredError,
  type FetchAvailableCoursesFn,
  type ResolvePlanItemFn,
  type ScheduleItemsFn,
} from "../plans/tools.js";
import { clientManager } from "../proxy/session.js";
import {
  fetchAvailableCourses as defaultFetchAvailableCourses,
  type FetchAvailableCoursesOptions,
  type ScraperClient,
} from "../scraper/courses.js";
import { fetchUserSchedule } from "../scraper/schedule.js";
import { ensureSessionId } from "./proxy.js";

// ── 依赖接口 ─────────────────────────────────────────────────

/** 路由所需的最小会话管理器接口；`JwSessionManager` 结构上兼容。 */
export interface PlansSessionManager {
  isLoggedIn(sessionId: string): Promise<boolean>;
  getOrCreate(sessionId: string): Promise<unknown>;
}

export type FetchScheduleFn = (
  client: unknown,
) => Promise<ScheduleCourse[]>;

export interface PlanRoutesOptions {
  store?: PlanStore;
  manager?: PlansSessionManager;
  tools?: PlanTools;
  resolvePlanItem?: ResolvePlanItemFn;
  scheduleItems?: ScheduleItemsFn;
  fetchAvailableCourses?: FetchAvailableCoursesFn;
  fetchSchedule?: FetchScheduleFn;
  analysisIterations?: number;
  baseUrl?: string;
}

const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

// ── 辅助函数 ─────────────────────────────────────────────────

function sendError(
  reply: FastifyReply,
  statusCode: number,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ success: false, error: message });
}

function ok<T>(data: T): { success: true; data: T } {
  return { success: true, data };
}

/** 优先使用合法格式的 `X-Client-Id`，否则回退浏览器会话 id。 */
function clientIdFromRequest(
  request: FastifyRequest,
  reply: FastifyReply,
): string {
  const raw = request.headers["x-client-id"];
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (typeof header === "string" && CLIENT_ID_PATTERN.test(header)) {
    return header;
  }
  return ensureSessionId(request, reply);
}

/** 返回已登录的教务客户端；未登录返回 `null`。 */
async function loggedInClient(
  request: FastifyRequest,
  reply: FastifyReply,
  manager: PlansSessionManager,
): Promise<unknown | null> {
  const sessionId = ensureSessionId(request, reply);
  if (!(await manager.isLoggedIn(sessionId))) {
    return null;
  }
  return manager.getOrCreate(sessionId);
}

/** 按当前设置重新评估资格，保证计划详情与分析结果一致（不落盘）。 */
async function withCurrentEligibility(
  store: PlanStore,
  plan: Plan,
  clientId: string,
): Promise<Plan> {
  const current = await store.getSettings(clientId);
  applyEligibility(plan.items, current);
  return plan;
}

function queryTokens(value: string | string[] | undefined): string[] | null {
  if (value === undefined) {
    return null;
  }
  return Array.isArray(value) ? value : [value];
}

const metricsQuerySchema = z.object({
  week: z.preprocess(
    (value) =>
      value === undefined || value === "" ? undefined : Number(value),
    z.number().int().optional(),
  ),
});

// ── 路由 ─────────────────────────────────────────────────────

export const plansRoutes: FastifyPluginAsync<PlanRoutesOptions> = async (
  app,
  options,
) => {
  const store = options.store ?? getStore();
  const manager = options.manager ?? clientManager;
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const analysisIterations =
    options.analysisIterations ?? settings.planAnalysisIterations;

  const resolvePlanItem: ResolvePlanItemFn =
    options.resolvePlanItem ??
    ((client, courseCode, seqCode) =>
      defaultResolvePlanItem(
        client as ScraperClient,
        courseCode,
        seqCode,
      ));
  const scheduleItems: ScheduleItemsFn =
    options.scheduleItems ??
    ((client) => defaultScheduleItems(client as ScraperClient));
  const fetchCourses: FetchAvailableCoursesFn =
    options.fetchAvailableCourses ??
    ((client, fetchOptions?: FetchAvailableCoursesOptions) =>
      defaultFetchAvailableCourses(client as ScraperClient, fetchOptions));
  const fetchSchedule: FetchScheduleFn =
    options.fetchSchedule ??
    ((client) => fetchUserSchedule(client as ScraperClient, { baseUrl }));

  const tools =
    options.tools ??
    new PlanTools({
      store,
      resolvePlanItem,
      scheduleItems,
      fetchAvailableCourses: fetchCourses,
    });

  // ── 计划 CRUD（静态路径优先于 /plans/:plan_id）────────────

  app.get("/plans", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    return ok(await tools.listPlans(clientId));
  });

  app.post("/plans", async (request, reply) => {
    const body = planCreateRequestSchema.parse(
      request.body,
    ) as PlanCreateRequest;
    const clientId = clientIdFromRequest(request, reply);

    let items: PlanItem[] | null = null;
    if (body.from_schedule) {
      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法从课表创建计划");
      }
      try {
        items = await scheduleItems(client);
      } catch (error) {
        request.log.warn(
          { err: error },
          "failed to load schedule for new plan",
        );
        return sendError(
          reply,
          502,
          "课表数据获取失败，教务系统暂时无法访问",
        );
      }
      // 新建计划只带入预制课程（含「必修」的真实课表课程）。
      items = items.filter((item) => item.prefab);
    }

    const plan = await store.createPlan(clientId, body.name, items ?? []);
    return ok(await withCurrentEligibility(store, plan, clientId));
  });

  app.post("/plans/ensure-default", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    const client = await loggedInClient(request, reply, manager);
    const [created, plan] = await store.ensureDefaultPlan(clientId, client, {
      fetchSchedule: (raw) => fetchSchedule(raw),
      scheduleCourseToItem,
    });
    if (plan !== null) {
      await withCurrentEligibility(store, plan, clientId);
    }
    return ok({ created, plan });
  });

  app.get("/plans/settings", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    return ok(await store.getSettings(clientId));
  });

  app.put("/plans/settings", async (request, reply) => {
    const body = planSettingsSchema.parse(request.body) as PlanSettings;
    const clientId = clientIdFromRequest(request, reply);
    return ok(await store.saveSettings(clientId, body));
  });

  app.get<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/select-preflight",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.getPlan(clientId, request.params.plan_id);
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }

      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法获取当前课表");
      }

      try {
        const result = await tools.selectPreflight(
          clientId,
          request.params.plan_id,
          client,
        );
        return ok(result);
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof LoginRequiredError) {
          return sendError(reply, 401, "未登录，无法获取当前课表");
        }
        request.log.warn({ err: error }, "select preflight failed");
        return sendError(
          reply,
          502,
          "课表数据获取失败，教务系统暂时无法访问",
        );
      }
    },
  );

  app.get<{
    Params: { plan_id: string };
    Querystring: {
      day?: string | string[];
      period?: string | string[];
      metric?: string | string[];
    };
  }>("/plans/:plan_id/series", async (request, reply) => {
    const sessionId = ensureSessionId(request, reply);
    if (!(await manager.isLoggedIn(sessionId))) {
      return sendError(reply, 401, "未登录，无法获取计划周序列");
    }

    const clientId = clientIdFromRequest(request, reply);
    const plan = await store.getPlan(clientId, request.params.plan_id);
    if (plan === null) {
      return sendError(reply, 404, "计划不存在");
    }

    const planSettings = await store.getSettings(clientId);
    try {
      const series = buildPlanSeries(
        plan,
        planSettings,
        queryTokens(request.query.day) as never,
        queryTokens(request.query.period) as never,
        queryTokens(request.query.metric) as never,
      );
      return ok(series);
    } catch (error) {
      return sendError(reply, 400, errorMessage(error));
    }
  });

  app.get<{ Params: { plan_id: string } }>(
    "/plans/:plan_id",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.getPlan(clientId, request.params.plan_id);
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }
      return ok(await withCurrentEligibility(store, plan, clientId));
    },
  );

  app.get<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/analysis",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.getPlan(clientId, request.params.plan_id);
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }

      try {
        const analysis = await tools.analyzePlan(
          clientId,
          request.params.plan_id,
          analysisIterations,
        );
        return ok(analysis);
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        return sendError(reply, 400, errorMessage(error));
      }
    },
  );

  app.patch<{ Params: { plan_id: string } }>(
    "/plans/:plan_id",
    async (request, reply) => {
      const body = planRenameRequestSchema.parse(
        request.body,
      ) as PlanRenameRequest;
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.renamePlan(
        clientId,
        request.params.plan_id,
        body.name,
      );
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }
      return ok(plan);
    },
  );

  app.delete<{ Params: { plan_id: string } }>(
    "/plans/:plan_id",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      const deleted = await store.deletePlan(
        clientId,
        request.params.plan_id,
      );
      if (!deleted) {
        return sendError(reply, 404, "计划不存在");
      }
      return ok({ deleted: true });
    },
  );

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/duplicate",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.duplicatePlan(
        clientId,
        request.params.plan_id,
      );
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }
      return ok(await withCurrentEligibility(store, plan, clientId));
    },
  );

  // ── 课程项 ─────────────────────────────────────────────────

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/items",
    async (request, reply) => {
      const body = planItemAddRequestSchema.parse(
        request.body,
      ) as PlanItemAddRequest;
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.getPlan(clientId, request.params.plan_id);
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }

      if (
        plan.items.some(
          (item) =>
            item.course_code === body.course_code &&
            item.seq_code === body.seq_code,
        )
      ) {
        return sendError(reply, 409, "课程已在计划中");
      }

      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法解析课程");
      }

      let item: PlanItem | null;
      try {
        item = await resolvePlanItem(
          client,
          body.course_code,
          body.seq_code,
        );
      } catch (error) {
        request.log.warn(
          { err: error },
          "failed to resolve course for plan item",
        );
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }

      if (item === null) {
        return sendError(reply, 422, "未知课程或课序号");
      }

      // 资格判定：force 只跳过「是否允许加入」，仍保留真实资格与原因。
      const planSettings = await store.getSettings(clientId);
      const [selectable, reasons] = evaluateItem(
        item,
        plan.items,
        planSettings,
      );
      item.selectable = selectable;
      item.select_reasons = [...reasons];
      item.forced = body.force;
      if (!selectable && !body.force) {
        const detail = reasons.join("；") || "不满足选课条件";
        return sendError(
          reply,
          422,
          `课程不可选：${detail}（可使用 force 强制加入）`,
        );
      }

      try {
        const updated = await store.addItem(
          clientId,
          request.params.plan_id,
          item,
        );
        return ok(await withCurrentEligibility(store, updated, clientId));
      } catch (error) {
        if (error instanceof DuplicateItemError) {
          return sendError(reply, 409, "课程已在计划中");
        }
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: { plan_id: string; course_code: string; seq_code: string } }>(
    "/plans/:plan_id/items/:course_code/:seq_code",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      try {
        const plan = await store.removeItem(
          clientId,
          request.params.plan_id,
          request.params.course_code,
          request.params.seq_code,
        );
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof ItemNotFoundError) {
          return sendError(reply, 404, "课程不在计划中");
        }
        throw error;
      }
    },
  );

  app.patch<{ Params: { plan_id: string; course_code: string; seq_code: string } }>(
    "/plans/:plan_id/items/:course_code/:seq_code",
    async (request, reply) => {
      const body = planItemPatchRequestSchema.parse(
        request.body,
      ) as PlanItemPatchRequest;
      if (
        body.locked === null &&
        body.required === null &&
        body.forced === null &&
        body.prefab === null
      ) {
        return sendError(reply, 400, "没有可更新的字段");
      }

      const clientId = clientIdFromRequest(request, reply);
      try {
        const plan = await store.patchItem(
          clientId,
          request.params.plan_id,
          request.params.course_code,
          request.params.seq_code,
          body,
        );
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof ItemNotFoundError) {
          return sendError(reply, 404, "课程不在计划中");
        }
        throw error;
      }
    },
  );

  // ── 通用工具层端点 ─────────────────────────────────────────

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/preview",
    async (request, reply) => {
      const body = planPreviewRequestSchema.parse(
        request.body,
      ) as PlanPreviewRequest;
      const clientId = clientIdFromRequest(request, reply);
      const plan = await store.getPlan(clientId, request.params.plan_id);
      if (plan === null) {
        return sendError(reply, 404, "计划不存在");
      }

      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法解析课程");
      }

      let item: PlanItem | null;
      try {
        item = await resolvePlanItem(
          client,
          body.course_code,
          body.seq_code,
        );
      } catch (error) {
        request.log.warn(
          { err: error },
          "failed to resolve course for preview",
        );
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }
      if (item === null) {
        return sendError(reply, 422, "未知课程或课序号");
      }

      const planSettings = await store.getSettings(clientId);
      return ok(tools.previewAdd(plan, item, planSettings));
    },
  );

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/items/batch",
    async (request, reply) => {
      const body = planItemsBatchRequestSchema.parse(
        request.body,
      ) as PlanItemsBatchRequest;
      const clientId = clientIdFromRequest(request, reply);
      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法解析课程");
      }

      try {
        const plan = await tools.addItems(clientId, request.params.plan_id, body.items, {
          replace: body.replace,
          client,
        });
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof DuplicateItemError) {
          return sendError(reply, 409, "课程已在计划中");
        }
        if (error instanceof CourseResolutionError) {
          return sendError(reply, 422, "未知课程或课序号");
        }
        if (error instanceof IneligibleItemError) {
          return sendError(reply, 422, error.message);
        }
        request.log.warn({ err: error }, "batch add items failed");
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }
    },
  );

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/items/remove-batch",
    async (request, reply) => {
      const body = planItemsBatchRequestSchema.parse(
        request.body,
      ) as PlanItemsBatchRequest;
      const clientId = clientIdFromRequest(request, reply);
      const identifiers = body.items.map(
        (item) => [item.course_code, item.seq_code] as const,
      );
      try {
        const plan = await tools.removeItems(
          clientId,
          request.params.plan_id,
          identifiers,
        );
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof ItemNotFoundError) {
          return sendError(reply, 404, "课程不在计划中");
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/items/replace",
    async (request, reply) => {
      const body = planItemReplaceRequestSchema.parse(
        request.body,
      ) as PlanItemReplaceRequest;
      const clientId = clientIdFromRequest(request, reply);
      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法解析课程");
      }

      try {
        const plan = await tools.replaceItem(
          clientId,
          request.params.plan_id,
          body.old_course_code,
          body.old_seq_code,
          body,
          { client },
        );
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof ItemNotFoundError) {
          return sendError(reply, 404, "课程不在计划中");
        }
        if (error instanceof DuplicateItemError) {
          return sendError(reply, 409, "课程已在计划中");
        }
        if (error instanceof CourseResolutionError) {
          return sendError(reply, 422, "未知课程或课序号");
        }
        if (error instanceof IneligibleItemError) {
          return sendError(reply, 422, error.message);
        }
        request.log.warn({ err: error }, "replace item failed");
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }
    },
  );

  app.get<{ Params: { plan_id: string }; Querystring: { week?: string } }>(
    "/plans/:plan_id/metrics",
    async (request, reply) => {
      const { week } = metricsQuerySchema.parse(request.query);
      const clientId = clientIdFromRequest(request, reply);
      try {
        const metrics = await tools.planMetrics(
          clientId,
          request.params.plan_id,
          week ?? null,
        );
        return ok(metrics);
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        throw error;
      }
    },
  );

  // ── 版本历史 ───────────────────────────────────────────────

  app.get<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/versions",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      try {
        return ok(
          await tools.listVersions(clientId, request.params.plan_id),
        );
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { plan_id: string; version_id: string } }>(
    "/plans/:plan_id/versions/:version_id/restore",
    async (request, reply) => {
      const clientId = clientIdFromRequest(request, reply);
      try {
        const plan = await tools.restoreVersion(
          clientId,
          request.params.plan_id,
          request.params.version_id,
        );
        return ok(await withCurrentEligibility(store, plan, clientId));
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof VersionNotFoundError) {
          return sendError(reply, 404, "版本不存在");
        }
        throw error;
      }
    },
  );

  // ── 通用优化 ───────────────────────────────────────────────

  app.post<{ Params: { plan_id: string } }>(
    "/plans/:plan_id/optimize",
    async (request, reply) => {
      const body = optimizeRequestSchema.parse(
        request.body,
      ) as OptimizeRequest;
      const clientId = clientIdFromRequest(request, reply);
      const client = await loggedInClient(request, reply, manager);
      if (client === null) {
        return sendError(reply, 401, "未登录，无法获取候选课程");
      }

      try {
        const result = await tools.optimizePlan(
          clientId,
          request.params.plan_id,
          body,
          { client },
        );
        return ok(result);
      } catch (error) {
        if (error instanceof PlanNotFoundError) {
          return sendError(reply, 404, "计划不存在");
        }
        if (error instanceof LoginRequiredError) {
          return sendError(reply, 401, "未登录，无法获取候选课程");
        }
        request.log.warn({ err: error }, "optimize plan failed");
        return sendError(
          reply,
          502,
          "课程数据获取失败，教务系统暂时无法访问",
        );
      }
    },
  );
};
