import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBaseApp } from "../src/app.js";
import type { HttpResponse } from "../src/lib/http.js";
import type { SingleSelectResult } from "../src/models/schemas.js";
import {
  GrabTaskManager,
  cancellableDelay,
  grabRoutes,
  type FetchFajhhFn,
  type GrabLogger,
  type GrabSessionManager,
  type SingleSelectFn,
} from "../src/routers/grab.js";
import type { ScraperClient } from "../src/scraper/courses.js";

const BASE = "http://zhjw.scu.edu.cn";

const silentLogger: GrabLogger = {
  info: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
};

interface SelectCall {
  courseCode: string;
  seqCode: string;
  fajhh: string;
  inputCode: string;
  dealType: string;
}

function successResult(code: string, seq: string): SingleSelectResult {
  return {
    course_code: code,
    seq_code: seq,
    success: true,
    message: "选课成功",
    need_captcha: false,
  };
}

function captchaResult(code: string, seq: string): SingleSelectResult {
  return {
    course_code: code,
    seq_code: seq,
    success: false,
    message: "需要验证码",
    need_captcha: true,
  };
}

function makeClient(): ScraperClient {
  return {
    fetch: async (url): Promise<HttpResponse> => ({
      statusCode: 200,
      headers: {},
      body: Buffer.from([1, 2, 3]),
      url,
      setCookie: [],
    }),
  };
}

function makeSessionManager(
  options: { loggedIn?: boolean; client?: ScraperClient } = {},
): GrabSessionManager {
  const client = options.client ?? makeClient();
  return {
    isLoggedIn: async (): Promise<boolean> => options.loggedIn ?? true,
    getOrCreate: async (): Promise<ScraperClient> => client,
  };
}

async function drainMicrotasks(rounds = 200): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

async function waitUntil(
  predicate: () => boolean,
  rounds = 400,
): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
  }
  throw new Error("等待条件超时");
}

/** 不排定定时器、仅在 abort 时放行的等待，用于验证幂等与停止。 */
function abortableDelay(
  _ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });
}

const immediateDelay = async (): Promise<void> => undefined;

// ── 任务管理器：轮询、取消、验证码 ────────────────────────────

describe("GrabTaskManager", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("失败课程按最小间隔重试，停止后清理定时器", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const doSelect: SingleSelectFn = async (_client, code) => {
      calls.push(code);
      return {
        course_code: code,
        seq_code: "01",
        success: false,
        message: "人数已满",
        need_captcha: false,
      };
    };
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect,
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: cancellableDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      2,
    );
    manager.startLoop(task);

    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);

    // 频率 2Hz → 500ms；未到间隔不重试。
    await vi.advanceTimersByTimeAsync(499);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(511);
    expect(calls.length).toBeGreaterThanOrEqual(2);

    expect(manager.stopTask(task.taskId)).toBe(true);
    await task.loopPromise;
    expect(task.status).toBe("stopped");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("成功后不再重试，任务完成且无悬挂定时器", async () => {
    vi.useFakeTimers();
    const calls: SelectCall[] = [];
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq, fajhh, options) => {
        calls.push({
          courseCode: code,
          seqCode: seq,
          fajhh,
          inputCode: options?.inputCode ?? "",
          dealType: options?.dealType ?? "",
        });
        return successResult(code, seq);
      },
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: immediateDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    manager.startLoop(task);
    await task.loopPromise;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.fajhh).toBe("FA-1");
    expect(calls[0]?.dealType).toBe("5");
    expect(task.status).toBe("completed");
    expect(task.toDict()).toMatchObject({ total: 1, success: 1, failed: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("开始时间未到时等待，停止后中止等待并清理", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code) => {
        calls.push(code);
        return successResult(code, "01");
      },
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: cancellableDelay,
      now: () => 0,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      new Date(5000).toISOString(),
      1,
    );
    manager.startLoop(task);
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toHaveLength(0);
    expect(task.status).toBe("waiting");
    expect(vi.getTimerCount()).toBe(1);

    manager.stopTask(task.taskId);
    await task.loopPromise;
    expect(task.status).toBe("stopped");
    expect(calls).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fajhh 获取失败按 5 秒重试直到成功", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchFajhh: FetchFajhhFn = async () => {
      attempts += 1;
      return attempts >= 3 ? "FA-1" : "";
    };
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq) => successResult(code, seq),
      fetchFajhh,
      baseUrl: BASE,
      logger: silentLogger,
      delay: cancellableDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    manager.startLoop(task);

    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(10);
    await task.loopPromise;

    expect(task.status).toBe("completed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("startLoop 幂等：重复启动不创建新循环", async () => {
    vi.useFakeTimers();
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq) => successResult(code, seq),
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: abortableDelay,
      now: () => 0,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      new Date(60_000).toISOString(),
      1,
    );
    manager.startLoop(task);
    const first = task.loopPromise;
    manager.startLoop(task);
    expect(task.loopPromise).toBe(first);

    manager.stopTask(task.taskId);
    await task.loopPromise;
    expect(task.status).toBe("stopped");
  });

  it("验证码：进入 captcha、提交后带输入码重试成功", async () => {
    vi.useFakeTimers();
    const inputs: string[] = [];
    const doSelect: SingleSelectFn = async (_client, code, seq, _fajhh, options) => {
      inputs.push(options?.inputCode ?? "");
      return inputs.length === 1
        ? captchaResult(code, seq)
        : successResult(code, seq);
    };
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect,
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: immediateDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    manager.startLoop(task);

    await waitUntil(() => task.status === "captcha");
    expect(task.toDict().captcha_image).toBe(
      `data:image/png;base64,${Buffer.from([1, 2, 3]).toString("base64")}`,
    );
    expect(manager.submitCaptcha(task.taskId, "1234")).toEqual({ ok: true });

    await task.loopPromise;
    expect(inputs).toEqual(["", "1234"]);
    expect(task.status).toBe("completed");
    expect(task.toDict().success).toBe(1);
    expect(task.toDict().captcha_image).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("验证码：停止任务会唤醒等待并中止循环", async () => {
    vi.useFakeTimers();
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq) => captchaResult(code, seq),
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: immediateDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    manager.startLoop(task);
    await waitUntil(() => task.status === "captcha");

    manager.stopTask(task.taskId);
    await task.loopPromise;
    expect(task.status).toBe("stopped");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("提交验证码时校验任务存在与 captcha 状态", () => {
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      delay: immediateDelay,
      logger: silentLogger,
    });
    expect(manager.submitCaptcha("missing", "1234")).toEqual({
      ok: false,
      statusCode: 404,
      error: "抢课任务不存在",
    });

    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    const result = manager.submitCaptcha(task.taskId, "1234");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.statusCode).toBe(400);
      expect(result.error).toContain("captcha");
    }
  });

  it("追加课程按课程号+课序号去重，结束任务重启", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq) => {
        calls.push(code);
        return successResult(code, seq);
      },
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: immediateDelay,
    });
    const task = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      "now",
      1,
    );
    manager.startLoop(task);
    await task.loopPromise;
    expect(task.status).toBe("completed");

    const added = manager.addCourses(task.taskId, [
      { course_code: "A", seq_code: "01" },
      { course_code: "B", seq_code: "02" },
    ]);
    expect(added?.added).toBe(1);
    expect(added?.task.status).toBe("waiting");
    expect(added?.task.startTime).toBe("now");
    expect(added?.task.courses).toHaveLength(2);

    await task.loopPromise;
    expect(task.status).toBe("completed");
    expect(task.toDict()).toMatchObject({ total: 2, success: 2 });

    // 全部重复时不重启，状态保持 completed。
    const noop = manager.addCourses(task.taskId, [
      { course_code: "A", seq_code: "01" },
      { course_code: "B", seq_code: "02" },
    ]);
    expect(noop?.added).toBe(0);
    expect(noop?.task.status).toBe("completed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stopAll 停止所有任务", async () => {
    vi.useFakeTimers();
    const manager = new GrabTaskManager({
      manager: makeSessionManager(),
      doSelect: async (_client, code, seq) => successResult(code, seq),
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: abortableDelay,
      now: () => 0,
    });
    const first = manager.createTask(
      "s1",
      [{ course_code: "A", seq_code: "01" }],
      new Date(60_000).toISOString(),
      1,
    );
    const second = manager.createTask(
      "s1",
      [{ course_code: "B", seq_code: "01" }],
      new Date(60_000).toISOString(),
      1,
    );
    manager.startLoop(first);
    manager.startLoop(second);
    manager.stopAll();
    await Promise.all([first.loopPromise, second.loopPromise]);
    expect(first.status).toBe("stopped");
    expect(second.status).toBe("stopped");
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ── 路由 ─────────────────────────────────────────────────────

describe("grab 路由", () => {
  let app: FastifyInstance;
  let taskManager: GrabTaskManager;
  let sessionManager: GrabSessionManager;
  let loggedIn: boolean;
  let selectBehavior: SingleSelectFn;
  let sessionCookie: string;

  function cookieFromResponse(
    headers: Record<string, unknown>,
  ): string {
    const raw = headers["set-cookie"];
    const values = Array.isArray(raw)
      ? raw.map(String)
      : raw === undefined
        ? []
        : [String(raw)];
    const sid = values.find((value) => value.startsWith("sid="));
    return sid ? (sid.split(";", 1)[0] ?? "") : "";
  }

  function post(url: string, payload: unknown): Promise<LightMyRequestResponse> {
    return app.inject({
      method: "POST",
      url,
      headers: { cookie: sessionCookie },
      payload: payload as Record<string, unknown>,
    });
  }

  beforeEach(async () => {
    loggedIn = true;
    const client = makeClient();
    sessionManager = {
      isLoggedIn: async (): Promise<boolean> => loggedIn,
      getOrCreate: async (): Promise<ScraperClient> => client,
    };
    selectBehavior = async (_client, code, seq) => successResult(code, seq);
    taskManager = new GrabTaskManager({
      manager: sessionManager,
      doSelect: (...args) => selectBehavior(...args),
      fetchFajhh: async () => "FA-1",
      baseUrl: BASE,
      logger: silentLogger,
      delay: immediateDelay,
    });

    app = createBaseApp({ cookieSecret: "test-secret" });
    app.get("/test/session", async (_request, reply) => {
      reply.setCookie("sid", "session-1", { signed: true, path: "/" });
      return { ok: true };
    });
    await app.register(grabRoutes, {
      prefix: "/api",
      manager: sessionManager,
      taskManager,
    });
    await app.ready();

    const response = await app.inject({ method: "GET", url: "/test/session" });
    sessionCookie = cookieFromResponse(response.headers);
    expect(sessionCookie).toMatch(/^sid=/);
  });

  afterEach(async () => {
    await app.close();
  });

  it("所有端点未登录返回 401 与旧版文案", async () => {
    loggedIn = false;
    const responses = await Promise.all([
      post("/api/courses/grab/start", {
        courses: [{ course_code: "A", seq_code: "01" }],
        start_time: "now",
        max_frequency: 1,
      }),
      app.inject({
        method: "GET",
        url: "/api/courses/grab/status?task_id=x",
        headers: { cookie: sessionCookie },
      }),
      post("/api/courses/grab/stop", { task_id: "x" }),
      post("/api/courses/grab/captcha", { task_id: "x", input_code: "1" }),
      app.inject({
        method: "GET",
        url: "/api/courses/grab/list",
        headers: { cookie: sessionCookie },
      }),
      post("/api/courses/grab/add", {
        task_id: "x",
        courses: [{ course_code: "A", seq_code: "01" }],
      }),
    ]);
    for (const response of responses) {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ success: false, error: "未登录" });
    }
  });

  it("开始空课程返回 400", async () => {
    const response = await post("/api/courses/grab/start", {
      courses: [],
      start_time: "now",
      max_frequency: 1,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      success: false,
      error: "请至少选择一门课程",
    });
  });

  it("开始/状态/列表/停止（幂等）返回结构与旧版一致", async () => {
    const start = await post("/api/courses/grab/start", {
      courses: [{ course_code: "A", seq_code: "01" }],
      start_time: "now",
      max_frequency: 1,
    });
    expect(start.statusCode).toBe(200);
    const started = start.json() as {
      success: boolean;
      data: { task_id: string; status: string; total: number };
    };
    expect(started.success).toBe(true);
    expect(started.data.total).toBe(1);
    // 与旧版一致：创建响应先读到 waiting，循环在微任务中推进。
    expect(started.data.status).toBe("waiting");
    expect(started.data.task_id).toHaveLength(8);

    const task = taskManager.getTask(started.data.task_id);
    expect(task).toBeDefined();
    await task?.loopPromise;
    expect(task?.status).toBe("completed");

    const status = await app.inject({
      method: "GET",
      url: `/api/courses/grab/status?task_id=${started.data.task_id}`,
      headers: { cookie: sessionCookie },
    });
    expect(status.statusCode).toBe(200);
    const statusBody = status.json() as {
      success: boolean;
      data: Record<string, unknown>;
    };
    expect(statusBody.data).toMatchObject({
      task_id: started.data.task_id,
      status: "completed",
      total: 1,
      success: 1,
    });

    const list = await app.inject({
      method: "GET",
      url: "/api/courses/grab/list",
      headers: { cookie: sessionCookie },
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json() as {
      success: boolean;
      data: { tasks: Array<Record<string, unknown>> };
    };
    expect(listBody.data.tasks).toHaveLength(1);
    expect(listBody.data.tasks[0]?.task_id).toBe(started.data.task_id);

    const stop = await post("/api/courses/grab/stop", {
      task_id: started.data.task_id,
    });
    expect(stop.statusCode).toBe(200);
    expect(stop.json()).toEqual({
      success: true,
      data: { task_id: started.data.task_id, status: "stopped" },
    });

    // 重复停止仍成功（旧版 stop_task 幂等）。
    const stopAgain = await post("/api/courses/grab/stop", {
      task_id: started.data.task_id,
    });
    expect(stopAgain.statusCode).toBe(200);

    const missingStatus = await app.inject({
      method: "GET",
      url: "/api/courses/grab/status?task_id=missing",
      headers: { cookie: sessionCookie },
    });
    expect(missingStatus.statusCode).toBe(404);
    expect(missingStatus.json()).toEqual({
      success: false,
      error: "抢课任务不存在",
    });
  });

  it("验证码端点提交后唤醒循环并完成选课", async () => {
    let calls = 0;
    selectBehavior = async (_client, code, seq) => {
      calls += 1;
      return calls === 1
        ? captchaResult(code, seq)
        : successResult(code, seq);
    };

    const start = await post("/api/courses/grab/start", {
      courses: [{ course_code: "A", seq_code: "01" }],
      start_time: "now",
      max_frequency: 1,
    });
    const taskId = (start.json() as { data: { task_id: string } }).data.task_id;
    const task = taskManager.getTask(taskId);
    expect(task).toBeDefined();
    await waitUntil(() => task?.status === "captcha");

    const submit = await post("/api/courses/grab/captcha", {
      task_id: taskId,
      input_code: "1234",
    });
    expect(submit.statusCode).toBe(200);
    expect(submit.json()).toEqual({
      success: true,
      data: { task_id: taskId, input_code: "1234" },
    });

    await task?.loopPromise;
    expect(task?.status).toBe("completed");
    expect(calls).toBe(2);

    // 非 captcha 状态提交返回 400。
    const wrongState = await post("/api/courses/grab/captcha", {
      task_id: taskId,
      input_code: "1234",
    });
    expect(wrongState.statusCode).toBe(400);
    const wrongBody = wrongState.json() as { error: string };
    expect(wrongBody.error).toContain("captcha");

    const missing = await post("/api/courses/grab/captcha", {
      task_id: "missing",
      input_code: "1234",
    });
    expect(missing.statusCode).toBe(404);
  });

  it("追加课程路由去重并在结束后重启", async () => {
    const start = await post("/api/courses/grab/start", {
      courses: [{ course_code: "A", seq_code: "01" }],
      start_time: "now",
      max_frequency: 1,
    });
    const taskId = (start.json() as { data: { task_id: string } }).data.task_id;
    const task = taskManager.getTask(taskId);
    await task?.loopPromise;
    expect(task?.status).toBe("completed");

    const add = await post("/api/courses/grab/add", {
      task_id: taskId,
      courses: [
        { course_code: "A", seq_code: "01" },
        { course_code: "B", seq_code: "02" },
      ],
    });
    expect(add.statusCode).toBe(200);
    expect(add.json()).toEqual({
      success: true,
      data: { task_id: taskId, status: "waiting", total: 2, added: 1 },
    });

    await task?.loopPromise;
    expect(task?.status).toBe("completed");
    expect(task?.toDict()).toMatchObject({ total: 2, success: 2 });

    const missing = await post("/api/courses/grab/add", {
      task_id: "missing",
      courses: [{ course_code: "C", seq_code: "03" }],
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      success: false,
      error: "抢课任务不存在",
    });
  });
});
