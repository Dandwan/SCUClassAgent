/**
 * 客户端标识解析（任务 011 s2）。
 *
 * 计划路由与启动状态路由共用同一口径：优先使用合法格式的 `X-Client-Id`，
 * 否则回退到签名 `sid` cookie。抽到此处避免两处实现漂移。
 *
 * 会话 cookie 的读取/创建仍由 `routers/proxy.ts` 的 `ensureSessionId` 负责，
 * 它只依赖 Fastify request/reply，不反向依赖本模块，因此不构成循环。
 */

import type { FastifyReply, FastifyRequest } from "fastify";

import { ensureSessionId } from "../routers/proxy.js";

export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** 优先使用合法格式的 `X-Client-Id`，否则回退浏览器会话 id。 */
export function clientIdFromRequest(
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
