/**
 * Fastify 应用装配。
 *
 * 路由优先级（与提案 §3 一致）：
 * 1. `/api/*` 业务接口（含 `/api/health`）；
 * 2. 内置前端静态资源：`/assets/*`、`/favicon.svg`、`/icons.svg` 与 SPA 白名单；
 * 3. 其余非 `/api` 路径透明转发教务系统。
 *
 * 同时注册 cookie 签名、CORS（与 Python 版白名单一致）、multipart、
 * 统一错误处理与 JSON 404。
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { ZodError } from "zod";

import { settings } from "./config.js";
import { errorMessage, isAppError } from "./lib/errors.js";
import { forwardTransparent } from "./proxy/handler.js";
import type { JwSessionClient } from "./proxy/session.js";
import { clientManager } from "./proxy/session.js";
import { aiRoutes } from "./routers/ai.js";
import { courseRoutes } from "./routers/courses.js";
import { credentialsRoutes } from "./routers/credentials.js";
import { debugSelectRoutes } from "./routers/debugSelect.js";
import { grabRoutes } from "./routers/grab.js";
import { introRoutes } from "./routers/intro.js";
import { plansRoutes } from "./routers/plans.js";
import { ensureSessionId, proxyRoutes } from "./routers/proxy.js";
import { ratingsRoutes } from "./routers/ratings.js";
import { scheduleRoutes } from "./routers/schedule.js";
import {
  settingsRoutes,
  type SettingsRoutesOptions,
} from "./routers/settings.js";
import { storageRoutes } from "./routers/storage.js";

export interface BaseAppOptions {
  logger?: boolean;
  cookieSecret?: string;
}

export interface TransparentSessionManager {
  getOrCreate(sessionId: string): Promise<JwSessionClient>;
}

export interface AppOptions extends BaseAppOptions {
  /** 前端构建产物目录；默认按源码/构建产物的相对位置推导。 */
  staticDir?: string | null;
  /** 是否启用教务透明代理兜底，默认 true。 */
  enableTransparentProxy?: boolean;
  /** 透明代理使用的会话管理器；测试可注入。 */
  proxyManager?: TransparentSessionManager;
  /** 网络设置路由依赖；测试可注入。 */
  network?: SettingsRoutesOptions;
}

const SPA_ROUTES: readonly string[] = [
  "/",
  "/login",
  "/courses",
  "/schedule",
  "/plans",
  "/ratings",
  "/settings",
];

const API_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
] as const;

function zodErrorMessage(error: ZodError): string {
  const first = error.issues[0];
  if (!first) {
    return "请求参数校验失败";
  }
  const path = first.path.length > 0 ? `${first.path.join(".")}: ` : "";
  return `请求参数校验失败：${path}${first.message}`;
}

function headerValue(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** 默认前端产物目录：`<repo>/frontend/dist`（src 与 dist 布局相同）。 */
export function defaultStaticDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "frontend", "dist");
}

/** 安装统一错误处理与 JSON 404。 */
function installErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (reply.sent) {
      request.log.error(error);
      return;
    }
    if (error instanceof ZodError) {
      reply.code(422).send({
        success: false,
        error: zodErrorMessage(error),
      });
      return;
    }
    if (isAppError(error)) {
      request.log.warn({ err: error }, "request failed");
      reply.code(error.statusCode).send({
        success: false,
        error: error.expose ? error.message : "服务器内部错误",
      });
      return;
    }
    // Fastify 自身抛出的 4xx（如 JSON 解析失败）保留状态码与可读消息。
    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;
    request.log.error({ err: error }, "unhandled request error");
    reply.code(statusCode).send({
      success: false,
      error: statusCode < 500 ? errorMessage(error) : "服务器内部错误",
    });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({
      success: false,
      error: request.url.startsWith("/api") ? "接口不存在" : "Not Found",
    });
  });
}

/** CORS：仅允许 `settings.corsOrigins` 列出的来源，携带凭据。 */
function installCors(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    const origin = headerValue(request.headers.origin);
    if (!origin || !settings.corsOrigins.includes(origin)) {
      return;
    }
    reply.header("access-control-allow-origin", origin);
    reply.header("vary", "Origin");
    reply.header("access-control-allow-credentials", "true");

    const requestedMethod = headerValue(
      request.headers["access-control-request-method"],
    );
    if (request.method === "OPTIONS" && requestedMethod) {
      reply.header("access-control-allow-methods", API_METHODS.join(","));
      const requestedHeaders = headerValue(
        request.headers["access-control-request-headers"],
      );
      reply.header(
        "access-control-allow-headers",
        requestedHeaders || "Content-Type, X-Client-Id",
      );
      reply.header("access-control-max-age", "600");
      reply.code(204).send();
    }
  });
}

function isSafeAssetPath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\")) {
    return false;
  }
  return !path.split("/").some((segment) => segment === ".." || segment === ".");
}

function bufferFromBody(body: unknown): Buffer | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  if (typeof body === "string") {
    return Buffer.from(body);
  }
  if (typeof body === "object") {
    try {
      return Buffer.from(JSON.stringify(body));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 最小基础应用（保留给既有测试与需要极简实例的场景）。
 */
export function createBaseApp(
  options: BaseAppOptions = {},
): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  app.register(cookie, {
    secret: options.cookieSecret ?? settings.sessionSecret,
    hook: "onRequest",
  });

  installErrorHandling(app);
  app.get("/api/health", async () => ({ status: "ok" }));

  return app;
}

/** 注册内置前端静态资源与 SPA 白名单。 */
function registerFrontend(
  app: FastifyInstance,
  staticDir: string | null,
): void {
  const distReady = staticDir !== null && existsSync(staticDir);
  let indexHtml: string | null = null;
  if (distReady) {
    try {
      const indexPath = join(staticDir, "index.html");
      if (existsSync(indexPath)) {
        indexHtml = readFileSync(indexPath, "utf8");
      }
    } catch (error) {
      app.log.warn({ err: error }, "failed to read frontend index.html");
    }
  }
  const serveAssets = distReady && indexHtml !== null;

  if (distReady) {
    app.register(fastifyStatic, {
      root: staticDir,
      prefix: "/",
      // 只装饰 reply.sendFile，不注册通配路由，避免与 SPA / 透明代理冲突。
      serve: false,
      decorateReply: true,
      index: false,
      dotfiles: "ignore",
    });
  }

  const notFoundReply = (reply: FastifyReply): FastifyReply =>
    reply.code(404).send({
      success: false,
      error: "前端静态资源不存在",
    });

  // 带哈希的构建资源长期缓存；favicon/icons 短缓存。
  app.get<{ Params: { "*": string } }>("/assets/*", async (request, reply) => {
    if (!serveAssets) {
      return notFoundReply(reply);
    }
    const assetPath = request.params["*"];
    if (!isSafeAssetPath(assetPath)) {
      return notFoundReply(reply);
    }
    return reply.sendFile(`assets/${assetPath}`, {
      cacheControl: true,
      maxAge: "1y",
      immutable: true,
    });
  });

  for (const file of ["favicon.svg", "icons.svg"] as const) {
    app.get(`/${file}`, async (_request, reply) => {
      if (!serveAssets) {
        return notFoundReply(reply);
      }
      return reply.sendFile(file, {
        cacheControl: true,
        maxAge: "1d",
      });
    });
  }

  const sendIndex = async (
    _request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    if (!serveAssets || indexHtml === null) {
      return notFoundReply(reply);
    }
    return reply
      .header("cache-control", "no-cache")
      .type("text/html; charset=utf-8")
      .send(indexHtml);
  };

  for (const route of SPA_ROUTES) {
    app.get(route, sendIndex);
  }
}

/** 注册教务透明代理兜底。未知 `/api` 路径保持 JSON 404，不转发教务。 */
function registerTransparentProxy(
  app: FastifyInstance,
  manager: TransparentSessionManager,
): void {
  app.route({
    method: [...API_METHODS],
    url: "/*",
    handler: async (request, reply) => {
      const rawUrl = request.raw.url ?? request.url;
      const queryIndex = rawUrl.indexOf("?");
      const path =
        queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
      const query = queryIndex >= 0 ? rawUrl.slice(queryIndex + 1) : "";

      if (path === "/api" || path.startsWith("/api/")) {
        return reply.code(404).send({
          success: false,
          error: "接口不存在",
        });
      }

      const sessionId = ensureSessionId(request, reply);
      const client = await manager.getOrCreate(sessionId);
      const contentType = headerValue(request.headers["content-type"]);

      try {
        const result = await forwardTransparent(client, {
          path,
          query: query || undefined,
          method: request.method,
          body: bufferFromBody(request.body),
          contentType,
        });
        reply.code(result.statusCode).header("content-type", result.contentType);
        return reply.send(result.body);
      } catch (error) {
        if (isAppError(error)) {
          return reply.code(error.statusCode).send({
            success: false,
            error: error.expose ? error.message : "代理请求失败",
          });
        }
        request.log.error({ err: error }, "transparent proxy failed");
        return reply.code(502).send({
          success: false,
          error: "代理请求失败",
        });
      }
    },
  });
}

/**
 * 完整应用装配：cookie、CORS、multipart、全部 `/api` 路由、静态前端与透明代理。
 */
export async function createApp(
  options: AppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  app.register(cookie, {
    secret: options.cookieSecret ?? settings.sessionSecret,
    hook: "onRequest",
  });
  app.register(multipart);

  // 未识别 Content-Type 的内容按原始字节读取，供透明代理原样转发教务表单。
  app.addContentTypeParser(
    "*",
    { parseAs: "buffer" },
    (_request, body, done) => {
      done(null, body);
    },
  );

  installCors(app);
  installErrorHandling(app);

  app.get("/api/health", async () => ({ status: "ok" }));

  await app.register(proxyRoutes, { prefix: "/api" });
  await app.register(scheduleRoutes, { prefix: "/api" });
  await app.register(courseRoutes, { prefix: "/api" });
  await app.register(plansRoutes, { prefix: "/api" });
  await app.register(introRoutes, { prefix: "/api" });
  await app.register(aiRoutes, { prefix: "/api" });
  await app.register(ratingsRoutes, { prefix: "/api" });
  await app.register(debugSelectRoutes, { prefix: "/api" });
  await app.register(grabRoutes, { prefix: "/api" });
  await app.register(settingsRoutes, {
    prefix: "/api",
    ...options.network,
  });
  await app.register(credentialsRoutes, { prefix: "/api" });
  await app.register(storageRoutes, { prefix: "/api" });

  const staticDir =
    options.staticDir === undefined ? defaultStaticDir() : options.staticDir;
  registerFrontend(app, staticDir);

  if (options.enableTransparentProxy !== false) {
    registerTransparentProxy(
      app,
      options.proxyManager ?? clientManager,
    );
  }

  return app;
}
