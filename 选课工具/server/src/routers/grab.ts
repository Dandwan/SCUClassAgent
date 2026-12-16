/**
 * 抢课任务管理（对齐原 Python `routers/grab.py`）。
 *
 * - `POST /courses/grab/start` — 创建并启动后台抢课任务；
 * - `GET /courses/grab/status` — 查询单个任务状态；
 * - `POST /courses/grab/stop` — 停止任务（幂等）；
 * - `POST /courses/grab/captcha` — 提交验证码，唤醒阻塞的循环；
 * - `GET /courses/grab/list` — 当前会话的全部任务；
 * - `POST /courses/grab/add` — 追加课程，必要时重启已结束任务。
 *
 * 轮询循环使用 async 函数 + `AbortController` + 可取消 `setTimeout`：
 * 停止任务会中止等待、清理定时器并唤醒验证码等待；服务关闭时
 * `grabManager.stopAll()` 停止全部任务。循环只按 `max_frequency` 的
 * 最小间隔（`1 / max_frequency` 秒）重试失败课程，与旧版一致，不阻塞事件循环。
 * 选课本身复用 `doSingleSelect`，真实提交只发生在用户实际运行时。
 */

import { randomUUID } from "node:crypto";

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { settings } from "../config.js";
import type { ScraperClient } from "../scraper/courses.js";
import {
  doSingleSelect,
  fetchFajhh as fetchFajhhDefault,
  type SelectionResultInfo,
  type SingleSelectOptions,
} from "./courses.js";
import {
  addGrabCoursesRequestSchema,
  grabCaptchaSubmitRequestSchema,
  startGrabRequestSchema,
  stopGrabRequestSchema,
  type GrabCourseStatusItem,
  type SingleSelectResult,
} from "../models/schemas.js";
import { clientManager } from "../proxy/session.js";
import { sessionIdFromRequest } from "./proxy.js";

// ── 依赖接口 ─────────────────────────────────────────────────

/** 路由与循环所需的最小会话管理器接口；`JwSessionManager` 结构上兼容。 */
export interface GrabSessionManager {
  isLoggedIn(sessionId: string): Promise<boolean>;
  getOrCreate(sessionId: string): Promise<ScraperClient>;
}

/** 单门选课函数签名（默认 `doSingleSelect`）。 */
export type SingleSelectFn = (
  client: ScraperClient,
  courseCode: string,
  seqCode: string,
  fajhh: string,
  options?: SingleSelectOptions,
) => Promise<SingleSelectResult>;

/** `fajhh` 获取函数签名（默认 `fetchFajhh`）。 */
export type FetchFajhhFn = (
  client: ScraperClient,
  baseUrl?: string,
) => Promise<string>;

export interface GrabLogger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  debug(...args: unknown[]): void;
}

const consoleLogger: GrabLogger = {
  info: (...args) => console.info(...args),
  warn: (...args) => console.warn(...args),
  debug: () => undefined,
};

/** 可取消等待；`signal` 中止时清理定时器并立即 resolve。 */
export function cancellableDelay(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ── 任务模型 ─────────────────────────────────────────────────

export type GrabTaskStatus =
  | "waiting"
  | "running"
  | "completed"
  | "stopped"
  | "captcha";

/** 单个抢课任务的状态与循环控制。 */
export class GrabTask {
  readonly taskId: string;
  readonly sessionId: string;
  status: GrabTaskStatus = "waiting";
  readonly courses: GrabCourseStatusItem[];
  startTime: string;
  readonly maxFrequency: number;
  readonly createdAt: string;
  captchaImage = "";

  /** 当前循环的 Promise（用于幂等启动与关闭等待）。 */
  loopPromise: Promise<void> | null = null;
  /** 当前运行使用的取消控制器；每次启动新循环重新创建。 */
  controller: AbortController | null = null;

  private captchaInput = "";
  private captchaSubmitted = false;
  private captchaResolve: (() => void) | null = null;

  constructor(
    taskId: string,
    sessionId: string,
    courses: ReadonlyArray<{ course_code: string; seq_code: string }>,
    startTime: string,
    maxFrequency: number,
    createdAt: string,
  ) {
    this.taskId = taskId;
    this.sessionId = sessionId;
    this.courses = courses.map((course) => ({
      course_code: course.course_code,
      seq_code: course.seq_code,
      status: "pending",
      message: "",
      attempts: 0,
    }));
    this.startTime = startTime;
    this.maxFrequency = maxFrequency;
    this.createdAt = createdAt;
  }

  /** 停止当前循环并唤醒验证码等待。 */
  abort(): void {
    this.controller?.abort();
    this.wakeCaptcha();
  }

  /** 进入验证码等待前重置提交状态。 */
  prepareCaptchaWait(): void {
    this.captchaInput = "";
    this.captchaSubmitted = false;
  }

  /** 提交验证码并唤醒等待中的循环。 */
  submitCaptcha(inputCode: string): void {
    this.captchaInput = inputCode;
    this.captchaSubmitted = true;
    const resolve = this.captchaResolve;
    this.captchaResolve = null;
    resolve?.();
  }

  /** 等待用户提交验证码；停止任务时由 `abort()` 唤醒。 */
  waitCaptcha(): Promise<void> {
    if (this.captchaSubmitted) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.captchaResolve = resolve;
    });
  }

  /** 唤醒验证码等待（停止任务时调用）。 */
  wakeCaptcha(): void {
    const resolve = this.captchaResolve;
    this.captchaResolve = null;
    resolve?.();
  }

  /** 循环使用的验证码输入值。 */
  get submittedCaptchaCode(): string {
    return this.captchaInput;
  }

  /** 与 Python `GrabTask.to_dict()` 对齐的响应结构。 */
  toDict(): Record<string, unknown> {
    const count = (status: string): number =>
      this.courses.filter((course) => course.status === status).length;
    const result: Record<string, unknown> = {
      task_id: this.taskId,
      status: this.status,
      total: this.courses.length,
      success: count("success"),
      failed: count("failed"),
      blocked: count("blocked"),
      pending: count("pending"),
      courses: this.courses.map((course) => ({
        course_code: course.course_code,
        seq_code: course.seq_code,
        status: course.status,
        message: course.message,
        attempts: course.attempts,
      })),
      start_time: this.startTime,
      max_frequency: this.maxFrequency,
      created_at: this.createdAt,
    };
    // 验证码状态时附带验证码图片（Base64 data URL）。
    if (this.status === "captcha" && this.captchaImage) {
      result.captcha_image = `data:image/png;base64,${this.captchaImage}`;
    }
    return result;
  }
}

// ── 任务管理器 ───────────────────────────────────────────────

export interface GrabTaskManagerOptions {
  manager?: GrabSessionManager;
  doSelect?: SingleSelectFn;
  fetchFajhh?: FetchFajhhFn;
  baseUrl?: string;
  logger?: GrabLogger;
  /** 可注入的定时等待，默认 `cancellableDelay`；测试可用于加速。 */
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** 可注入的时钟（毫秒），默认 `Date.now`。 */
  now?: () => number;
  /** 可注入的任务 ID 生成器，默认 `randomUUID().slice(0, 8)`。 */
  idFactory?: () => string;
  /** 失败后最小重试间隔（毫秒）的上限保护，默认沿用旧版语义不加保护。 */
  fajhhRetryMs?: number;
}

/** 管理后台抢课任务的创建、运行和查询。 */
export class GrabTaskManager {
  private readonly tasks = new Map<string, GrabTask>();
  private readonly manager: GrabSessionManager;
  private readonly doSelect: SingleSelectFn;
  private readonly fetchFajhhFn: FetchFajhhFn;
  private readonly baseUrl: string;
  private readonly logger: GrabLogger;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly idFactory: () => string;
  private readonly fajhhRetryMs: number;

  constructor(options: GrabTaskManagerOptions = {}) {
    this.manager = options.manager ?? clientManager;
    this.doSelect = options.doSelect ?? doSingleSelect;
    this.fetchFajhhFn = options.fetchFajhh ?? fetchFajhhDefault;
    this.baseUrl = options.baseUrl ?? settings.jwBaseUrl;
    this.logger = options.logger ?? consoleLogger;
    this.delay = options.delay ?? cancellableDelay;
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => randomUUID().slice(0, 8));
    this.fajhhRetryMs = options.fajhhRetryMs ?? 5000;
  }

  /** 创建任务（尚未启动）。 */
  createTask(
    sessionId: string,
    courses: ReadonlyArray<{ course_code: string; seq_code: string }>,
    startTime: string,
    maxFrequency: number,
  ): GrabTask {
    const task = new GrabTask(
      this.idFactory(),
      sessionId,
      courses,
      startTime,
      maxFrequency,
      new Date(this.now()).toISOString(),
    );
    this.tasks.set(task.taskId, task);
    return task;
  }

  /** 启动后台循环；已在运行则忽略（幂等）。 */
  startLoop(task: GrabTask): void {
    if (task.loopPromise) {
      return;
    }
    const controller = new AbortController();
    task.controller = controller;
    // 与 Python `asyncio.create_task` 对齐：先返回让调用方读到 `waiting`
    // 创建态，再在下一个微任务开始推进状态机。
    const promise = Promise.resolve()
      .then(() => this.runLoop(task, controller.signal))
      .catch((error: unknown) => {
        this.logger.warn(
          `Grab ${task.taskId}: loop failed:`,
          error instanceof Error ? error.message : String(error),
        );
        if (task.status !== "stopped") {
          task.status = "stopped";
        }
      })
      .finally(() => {
        if (task.loopPromise === promise) {
          task.loopPromise = null;
        }
        if (task.controller === controller) {
          task.controller = null;
        }
      });
    task.loopPromise = promise;
  }

  /** 主循环：等开始时间 → 取 fajhh → 逐门选课/验证码 → 按频率重试。 */
  private async runLoop(
    task: GrabTask,
    signal: AbortSignal,
  ): Promise<void> {
    // 启动前已被停止（例如服务关闭）时直接退出，避免覆盖 stopped 状态。
    if (this.isStopped(task, signal)) {
      return;
    }

    // ── 等待开始时间 ──
    if (task.startTime.trim().toLowerCase() !== "now") {
      const startMs = Date.parse(task.startTime);
      if (Number.isNaN(startMs)) {
        this.logger.warn(
          `Grab ${task.taskId}: invalid start_time '${task.startTime}'`,
        );
      } else {
        const waitMs = startMs - this.now();
        if (waitMs > 0) {
          this.logger.info(
            `Grab ${task.taskId}: waiting ${Math.round(waitMs / 1000)}s until ${task.startTime}`,
          );
          task.status = "waiting";
          await this.delay(waitMs, signal);
        }
      }
    }

    if (this.isStopped(task, signal)) {
      return;
    }

    task.status = "running";
    this.logger.info(
      `Grab ${task.taskId}: started (${task.courses.length} courses, ${task.maxFrequency} Hz)`,
    );

    let client: ScraperClient;
    try {
      client = await this.manager.getOrCreate(task.sessionId);
    } catch (error) {
      this.logger.warn(
        `Grab ${task.taskId}: cannot create jw client:`,
        error instanceof Error ? error.message : String(error),
      );
      task.status = "stopped";
      return;
    }

    // ── 获取 fajhh（失败每 5 秒重试直到成功或被停止）──
    let fajhh = "";
    while (!this.isStopped(task, signal) && !fajhh) {
      try {
        fajhh = await this.fetchFajhhFn(client, this.baseUrl);
      } catch (error) {
        this.logger.warn(
          `Grab ${task.taskId}: fetch fajhh failed:`,
          error instanceof Error ? error.message : String(error),
        );
        fajhh = "";
      }
      if (!fajhh) {
        this.logger.warn(
          `Grab ${task.taskId}: failed to fetch fajhh, retrying in ${Math.round(this.fajhhRetryMs / 1000)}s`,
        );
        await this.delay(this.fajhhRetryMs, signal);
      }
    }

    if (this.isStopped(task, signal)) {
      return;
    }

    const minIntervalMs =
      task.maxFrequency > 0 ? 1000 / task.maxFrequency : 1000;

    // ── 主循环 ──
    while (!this.isStopped(task, signal)) {
      const toRetry = task.courses.filter(
        (course) => course.status === "pending" || course.status === "failed",
      );

      if (toRetry.length === 0) {
        if (
          task.courses.every(
            (course) =>
              course.status === "success" || course.status === "blocked",
          )
        ) {
          task.status = "completed";
        }
        break;
      }

      for (const course of toRetry) {
        if (this.isStopped(task, signal)) {
          break;
        }

        const result = await this.doSelect(
          client,
          course.course_code,
          course.seq_code,
          fajhh,
          { baseUrl: this.baseUrl, inputCode: "", dealType: "5" },
        );
        course.attempts += 1;

        if (result.success) {
          course.status = "success";
          course.message = "选课成功";
          this.logger.info(
            `Grab ${task.taskId}: ${course.course_code}_${course.seq_code} success (attempt ${course.attempts})`,
          );
          continue;
        }

        if (result.need_captcha) {
          course.status = "blocked";
          course.message = "需要验证码";
          await this.handleCaptcha(task, client, course, fajhh, signal);
          continue;
        }

        course.status = "failed";
        course.message = (result.message || "选课失败").slice(0, 100);
        this.logger.debug(
          `Grab ${task.taskId}: ${course.course_code}_${course.seq_code} failed: ${course.message}`,
        );

        // 仅在失败后等待频率间隔。
        await this.delay(minIntervalMs, signal);
      }

      // 给其他异步任务让出控制权（不阻塞事件循环）。
      await this.delay(10, signal);
    }

    this.logger.info(`Grab ${task.taskId}: finished (status=${task.status})`);
  }

  /** 处理单门课程的验证码等待/重试直到成功、失败或被停止。 */
  private async handleCaptcha(
    task: GrabTask,
    client: ScraperClient,
    course: GrabCourseStatusItem,
    fajhh: string,
    signal: AbortSignal,
  ): Promise<void> {
    while (!this.isStopped(task, signal)) {
      // 1) 刷新验证码图片
      try {
        const response = await client.fetch(
          `${this.baseUrl}/student/courseSelect/selectCourse/getYzmPic`,
          {
            headers: {
              Referer: `${this.baseUrl}/student/courseSelect/selectCourse/index`,
            },
            timeoutMs: 15_000,
            signal,
          },
        );
        task.captchaImage = response.body.toString("base64");
      } catch (error) {
        if (this.isStopped(task, signal)) {
          break;
        }
        this.logger.warn(
          `Grab ${task.taskId}: fetch captcha image failed:`,
          error instanceof Error ? error.message : String(error),
        );
        task.captchaImage = "";
      }

      // 2) 通知前端需要验证码
      task.status = "captcha";
      task.prepareCaptchaWait();

      // 3) 等待用户输入验证码
      await task.waitCaptcha();

      if (this.isStopped(task, signal)) {
        break;
      }

      // 4) 用验证码重试选课
      const retryResult = await this.doSelect(
        client,
        course.course_code,
        course.seq_code,
        fajhh,
        {
          baseUrl: this.baseUrl,
          inputCode: task.submittedCaptchaCode,
          dealType: "5",
        },
      );
      course.attempts += 1;

      if (retryResult.success) {
        course.status = "success";
        course.message = "选课成功";
        task.captchaImage = "";
        this.logger.info(
          `Grab ${task.taskId}: ${course.course_code}_${course.seq_code} captcha passed (attempt ${course.attempts})`,
        );
        break;
      }
      if (retryResult.need_captcha) {
        course.status = "blocked";
        course.message = "验证码错误，请重试";
        this.logger.info(
          `Grab ${task.taskId}: ${course.course_code}_${course.seq_code} captcha wrong, retrying`,
        );
        continue;
      }

      course.status = "failed";
      course.message = (retryResult.message || "选课失败").slice(0, 100);
      task.captchaImage = "";
      this.logger.info(
        `Grab ${task.taskId}: ${course.course_code}_${course.seq_code} failed after captcha: ${course.message}`,
      );
      break;
    }

    // 恢复 running（若未被停止）。
    if (task.status === "captcha") {
      task.status = "running";
    }
  }

  private isStopped(task: GrabTask, signal: AbortSignal): boolean {
    return task.status === "stopped" || signal.aborted;
  }

  /** 停止任务；任务不存在返回 false。 */
  stopTask(taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task) {
      return false;
    }
    task.status = "stopped";
    task.abort();
    return true;
  }

  /** 停止全部任务（服务关闭/进程退出时调用）。 */
  stopAll(): void {
    for (const task of this.tasks.values()) {
      task.status = "stopped";
      task.abort();
    }
  }

  /** 获取任务状态；不存在返回 null。 */
  getStatus(taskId: string): Record<string, unknown> | null {
    return this.tasks.get(taskId)?.toDict() ?? null;
  }

  /** 获取任务对象（供路由与测试使用）。 */
  getTask(taskId: string): GrabTask | undefined {
    return this.tasks.get(taskId);
  }

  /** 指定会话的全部任务，最新创建在前。 */
  listTasks(sessionId: string): Array<Record<string, unknown>> {
    return [...this.tasks.values()]
      .filter((task) => task.sessionId === sessionId)
      .sort((a, b) =>
        b.createdAt === a.createdAt
          ? b.taskId.localeCompare(a.taskId)
          : b.createdAt.localeCompare(a.createdAt),
      )
      .map((task) => task.toDict());
  }

  /**
   * 追加课程到任务；按 `(course_code, seq_code)` 去重。
   * 任务已结束且确有新增时，以 `start_time="now"` 重新启动。
   */
  addCourses(
    taskId: string,
    courses: ReadonlyArray<{ course_code: string; seq_code: string }>,
  ): { task: GrabTask; added: number } | null {
    const task = this.tasks.get(taskId);
    if (!task) {
      return null;
    }
    const existing = new Set(
      task.courses.map(
        (course) => `${course.course_code}\u0000${course.seq_code}`,
      ),
    );
    let added = 0;
    for (const course of courses) {
      const key = `${course.course_code}\u0000${course.seq_code}`;
      if (existing.has(key)) {
        continue;
      }
      existing.add(key);
      task.courses.push({
        course_code: course.course_code,
        seq_code: course.seq_code,
        status: "pending",
        message: "",
        attempts: 0,
      });
      added += 1;
    }

    if (
      (task.status === "completed" || task.status === "stopped") &&
      added > 0
    ) {
      task.status = "waiting";
      task.startTime = "now";
      this.startLoop(task);
      this.logger.info(
        `Grab ${taskId}: restarted with ${added} new courses (total ${task.courses.length})`,
      );
    } else {
      this.logger.info(
        `Grab ${taskId}: added ${added} courses (total ${task.courses.length})`,
      );
    }

    return { task, added };
  }

  /** 提交验证码；任务不存在或状态不符返回错误说明。 */
  submitCaptcha(
    taskId: string,
    inputCode: string,
  ):
    | { ok: true }
    | { ok: false; statusCode: number; error: string } {
    const task = this.tasks.get(taskId);
    if (!task) {
      return { ok: false, statusCode: 404, error: "抢课任务不存在" };
    }
    if (task.status !== "captcha") {
      return {
        ok: false,
        statusCode: 400,
        error: `抢课任务当前状态不是 captcha（${task.status}）`,
      };
    }
    task.submitCaptcha(inputCode);
    this.logger.info(`Grab ${taskId}: captcha submitted`);
    return { ok: true };
  }
}

// 全局单例（与原 Python `grab_manager` 对应）。
export const grabManager = new GrabTaskManager();

// ── 路由 ─────────────────────────────────────────────────────

export interface GrabRoutesOptions {
  /** 登录校验与教务客户端管理器。 */
  manager?: GrabSessionManager;
  /** 抢课任务管理器，默认全局 `grabManager`。 */
  taskManager?: GrabTaskManager;
}

const statusQuerySchema = z.object({ task_id: z.string() });

async function requireSession(
  request: FastifyRequest,
  reply: FastifyReply,
  manager: GrabSessionManager,
): Promise<string | null> {
  const sessionId = sessionIdFromRequest(request);
  if (!sessionId || !(await manager.isLoggedIn(sessionId))) {
    reply.code(401).send({ success: false, error: "未登录" });
    return null;
  }
  return sessionId;
}

export const grabRoutes: FastifyPluginAsync<GrabRoutesOptions> = async (
  app,
  options,
) => {
  const manager = options.manager ?? clientManager;
  const tasks = options.taskManager ?? grabManager;

  // 应用关闭时停止所有任务并清理定时器/验证码等待。
  app.addHook("onClose", async () => {
    tasks.stopAll();
  });

  app.post("/courses/grab/start", async (request, reply) => {
    const body = startGrabRequestSchema.parse(request.body);

    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    if (body.courses.length === 0) {
      return reply
        .code(400)
        .send({ success: false, error: "请至少选择一门课程" });
    }

    const task = tasks.createTask(
      sessionId,
      body.courses,
      body.start_time,
      body.max_frequency,
    );
    tasks.startLoop(task);

    request.log.info(
      { taskId: task.taskId, courses: body.courses.length, start: body.start_time, frequency: body.max_frequency },
      "grab started",
    );

    return {
      success: true,
      data: {
        task_id: task.taskId,
        status: task.status,
        total: task.courses.length,
      },
    };
  });

  app.get("/courses/grab/status", async (request, reply) => {
    const query = statusQuerySchema.parse(request.query);

    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    const status = tasks.getStatus(query.task_id);
    if (!status) {
      return reply
        .code(404)
        .send({ success: false, error: "抢课任务不存在" });
    }
    return { success: true, data: status };
  });

  app.post("/courses/grab/stop", async (request, reply) => {
    const body = stopGrabRequestSchema.parse(request.body);

    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    if (!tasks.stopTask(body.task_id)) {
      return reply
        .code(404)
        .send({ success: false, error: "抢课任务不存在" });
    }

    request.log.info({ taskId: body.task_id }, "grab stopped");
    return {
      success: true,
      data: { task_id: body.task_id, status: "stopped" },
    };
  });

  app.post("/courses/grab/captcha", async (request, reply) => {
    const body = grabCaptchaSubmitRequestSchema.parse(request.body);

    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    const result = tasks.submitCaptcha(body.task_id, body.input_code);
    if (!result.ok) {
      return reply
        .code(result.statusCode)
        .send({ success: false, error: result.error });
    }

    return {
      success: true,
      data: { task_id: body.task_id, input_code: body.input_code },
    };
  });

  app.get("/courses/grab/list", async (request, reply) => {
    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    return { success: true, data: { tasks: tasks.listTasks(sessionId) } };
  });

  app.post("/courses/grab/add", async (request, reply) => {
    const body = addGrabCoursesRequestSchema.parse(request.body);

    const sessionId = await requireSession(request, reply, manager);
    if (!sessionId) {
      return reply;
    }

    const result = tasks.addCourses(body.task_id, body.courses);
    if (!result) {
      return reply
        .code(404)
        .send({ success: false, error: "抢课任务不存在" });
    }

    return {
      success: true,
      data: {
        task_id: result.task.taskId,
        status: result.task.status,
        total: result.task.courses.length,
        added: result.added,
      },
    };
  });
};

// 供测试或调用方复用的结果类型别名。
export type { SelectionResultInfo };
