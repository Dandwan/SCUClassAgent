/**
 * AI 上游设置与 Agent 对话 API（任务 012 s9），移植自原 Python
 * `routers/ai.py`。
 *
 * 端点（统一挂在 `/api` 下，响应沿用 `{success, data, error}`）：
 *
 * - `GET    /ai/providers`                   上游列表（脱敏）
 * - `POST   /ai/providers`                   新建上游
 * - `POST   /ai/providers/test`              最小 chat/tools 探测
 * - `PATCH  /ai/providers/{provider_id}`     更新上游
 * - `DELETE /ai/providers/{provider_id}`     删除上游
 * - `POST   /ai/providers/{provider_id}/activate` 启用指定上游（单 active）
 * - `POST   /ai/chat`                        Agent 对话，返回 SSE
 * - `POST   /ai/conversations/{id}/answer`   回答 ask_user 并恢复 SSE
 * - `DELETE /ai/conversations/{id}`          清空会话
 *
 * 安全：响应、错误信息与日志均不包含明文或密文 Key；连接测试不记录请求体。
 * 聊天以 `text/event-stream` 流式返回，事件格式为 `event: <name>\ndata: <json>`。
 */

import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { z } from "zod";

import {
  AgentError,
  AgentConversationConflict,
  AgentConversationNotFound,
  askUserAnswerSchema,
  clearAllConversations,
  getConversation,
  prepareAnswer,
  prepareChat,
  resetConversation,
  resumeChat,
  startChat,
  type AgentRuntimeDeps,
  type JwClientGetter,
  type PendingQuestion,
} from "../ai/agent.js";
import { CryptoError } from "../ai/crypto.js";
import {
  aiProviderCreateSchema,
  aiProviderTestRequestSchema,
  aiProviderUpdateSchema,
  activateProvider,
  createProvider,
  deleteProvider,
  listProviders,
  probeTools,
  resolveTestTarget,
  updateProvider,
  PROBE_TIMEOUT_MS,
  ProviderNotFoundError,
  ProviderRequestError,
  type AiProviderTestRequest,
  type ProviderStoreOptions,
} from "../ai/providers.js";
import { errorMessage } from "../lib/errors.js";
import { encodeSseEvent } from "../lib/sse.js";
import { clientManager } from "../proxy/session.js";
import { ensureSessionId } from "./proxy.js";

const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** 一次对话请求；conversation_id 缺省时由服务端生成。 */
const chatRequestSchema = z.object({
  conversation_id: z.string().max(64).nullable().optional(),
  message: z.string().min(1).max(8000),
});

const SSE_HEADERS = {
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export interface AiSessionManager {
  isLoggedIn(sessionId: string): Promise<boolean>;
  getOrCreate(sessionId: string): Promise<unknown>;
}

export interface AiLogger {
  warn(message: string): void;
  error?(message: string): void;
}

export interface AiRoutesOptions {
  /** 上游配置存储选项（测试注入临时文件）。 */
  providerOptions?: ProviderStoreOptions;
  /** Agent 运行时依赖（假流、临时计划/评价库）。 */
  agentDeps?: AgentRuntimeDeps;
  /** 连接测试可注入 fetch；测试不访问真实网络。 */
  probeFetch?: typeof fetch;
  /** 连接测试超时（毫秒）。 */
  probeTimeoutMs?: number;
  /** 会话管理器；默认使用全局 `clientManager`。 */
  manager?: AiSessionManager;
  logger?: AiLogger;
  /** 测试辅助：清空全部内存会话。 */
  clearSessions?: boolean;
}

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

function effectiveProviderOptions(
  options: AiRoutesOptions,
): ProviderStoreOptions | undefined {
  return options.providerOptions ?? options.agentDeps?.providerOptions;
}

function loggerOf(options: AiRoutesOptions): AiLogger {
  return options.logger ?? console;
}

/**
 * 按当前会话构造获取已登录教务客户端的异步 getter。
 * `sessionId` 在返回 SSE 响应前解析，避免在流中再写 cookie。
 */
function jwClientGetter(
  sessionId: string,
  manager: AiSessionManager,
): JwClientGetter {
  return async () => {
    if (!(await manager.isLoggedIn(sessionId))) {
      return null;
    }
    return manager.getOrCreate(sessionId);
  };
}

/** 把 Agent 事件流编码为 SSE 文本；异常统一转为 `error` 事件。 */
async function* encodeEvents(
  events: AsyncIterable<{ event: string; data: Record<string, unknown> }>,
  logger: AiLogger,
): AsyncGenerator<string, void, void> {
  try {
    for await (const item of events) {
      yield encodeSseEvent(item.event || "message", item.data ?? {});
    }
  } catch (error) {
    if (error instanceof AgentError) {
      yield encodeSseEvent("error", { message: error.message });
      return;
    }
    logger.error?.(`AI chat stream failed: ${errorMessage(error)}`);
    yield encodeSseEvent("error", {
      message: "AI 对话处理失败，请稍后重试",
    });
  }
}

/** 以 `text/event-stream` 发送 SSE；客户端断开时销毁可读流释放资源。 */
function sendSse(
  reply: FastifyReply,
  events: AsyncIterable<{ event: string; data: Record<string, unknown> }>,
  logger: AiLogger,
): FastifyReply {
  const readable = Readable.from(encodeEvents(events, logger), {
    objectMode: false,
  });
  // 流内异常只记录日志并结束流，避免冒泡到 Fastify 错误处理后在已声明的
  // `text/event-stream` 头上序列化 JSON 响应。
  readable.on("error", (error: unknown) => {
    logger.error?.(`AI SSE stream error: ${errorMessage(error)}`);
  });
  // 注意：Node 的 IncomingMessage 在 POST 请求体读完后就会触发 `close`，
  // 不能用它判断客户端断开。监听响应对象，且仅在响应尚未写完时销毁流。
  reply.raw.on("close", () => {
    if (!reply.raw.writableFinished && !readable.destroyed) {
      readable.destroy();
    }
  });
  return reply
    .code(200)
    .header("Content-Type", "text/event-stream; charset=utf-8")
    .headers(SSE_HEADERS)
    .send(readable);
}

// ── 路由 ─────────────────────────────────────────────────────

export const aiRoutes: FastifyPluginAsync<AiRoutesOptions> = async (
  app,
  options,
) => {
  const providerOptions = effectiveProviderOptions(options);
  const manager = options.manager ?? clientManager;
  const logger = loggerOf(options);

  if (options.clearSessions) {
    clearAllConversations();
  }

  // ── 上游 CRUD ──────────────────────────────────────────────

  app.get("/ai/providers", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    return ok(await listProviders(clientId, providerOptions));
  });

  app.post("/ai/providers", async (request, reply) => {
    const body = aiProviderCreateSchema.parse(request.body);
    const clientId = clientIdFromRequest(request, reply);
    try {
      const provider = await createProvider(clientId, body, providerOptions);
      return ok(provider);
    } catch (error) {
      if (error instanceof CryptoError) {
        logger.error?.(`Failed to encrypt provider key: ${error.message}`);
        return sendError(
          reply,
          500,
          "API Key 加密保存失败，请检查本机主密钥",
        );
      }
      throw error;
    }
  });

  app.post("/ai/providers/test", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    const body = aiProviderTestRequestSchema.parse(
      request.body,
    ) as AiProviderTestRequest;
    try {
      const target = await resolveTestTarget(
        clientId,
        body,
        providerOptions,
      );
      if (target === null) {
        return sendError(
          reply,
          400,
          "请提供 base_url 与 model，或选择已保存的上游",
        );
      }
      if (!target.api_key) {
        return sendError(reply, 400, "未提供 API Key，无法测试连接");
      }
      const result = await probeTools(
        target.base_url,
        target.model,
        target.api_key,
        options.probeFetch ?? fetch,
        options.probeTimeoutMs ?? PROBE_TIMEOUT_MS,
      );
      return ok(result);
    } catch (error) {
      if (error instanceof ProviderNotFoundError) {
        return sendError(reply, 404, "上游不存在");
      }
      if (error instanceof CryptoError) {
        logger.error?.(
          `Failed to decrypt provider key for test: ${error.message}`,
        );
        return sendError(
          reply,
          500,
          "API Key 解密失败，请检查本机主密钥",
        );
      }
      if (error instanceof ProviderRequestError) {
        return sendError(reply, 400, error.message);
      }
      throw error;
    }
  });

  app.patch("/ai/providers/:provider_id", async (request, reply) => {
    const params = request.params as { provider_id: string };
    const body = aiProviderUpdateSchema.parse(request.body);
    if (Object.keys(body).length === 0) {
      return sendError(reply, 400, "没有可更新的字段");
    }
    const clientId = clientIdFromRequest(request, reply);
    try {
      const provider = await updateProvider(
        clientId,
        params.provider_id,
        body,
        providerOptions,
      );
      return ok(provider);
    } catch (error) {
      if (error instanceof ProviderNotFoundError) {
        return sendError(reply, 404, "上游不存在");
      }
      if (error instanceof CryptoError) {
        logger.error?.(`Failed to encrypt provider key: ${error.message}`);
        return sendError(
          reply,
          500,
          "API Key 加密保存失败，请检查本机主密钥",
        );
      }
      throw error;
    }
  });

  app.delete("/ai/providers/:provider_id", async (request, reply) => {
    const params = request.params as { provider_id: string };
    const clientId = clientIdFromRequest(request, reply);
    try {
      await deleteProvider(
        clientId,
        params.provider_id,
        providerOptions,
      );
    } catch (error) {
      if (error instanceof ProviderNotFoundError) {
        return sendError(reply, 404, "上游不存在");
      }
      throw error;
    }
    return ok({ deleted: true });
  });

  app.post(
    "/ai/providers/:provider_id/activate",
    async (request, reply) => {
      const params = request.params as { provider_id: string };
      const clientId = clientIdFromRequest(request, reply);
      try {
        const provider = await activateProvider(
          clientId,
          params.provider_id,
          providerOptions,
        );
        return ok(provider);
      } catch (error) {
        if (error instanceof ProviderNotFoundError) {
          return sendError(reply, 404, "上游不存在");
        }
        throw error;
      }
    },
  );

  // ── Agent 对话 ─────────────────────────────────────────────

  app.post("/ai/chat", async (request, reply) => {
    const body = chatRequestSchema.parse(request.body);
    const clientId = clientIdFromRequest(request, reply);
    const conversationId =
      (body.conversation_id ?? "").trim() || randomUUID().replace(/-/g, "");

    try {
      prepareChat(clientId, conversationId);
    } catch (error) {
      if (error instanceof AgentConversationConflict) {
        return sendError(reply, 409, error.message);
      }
      throw error;
    }

    const sessionId = ensureSessionId(request, reply);
    const events = startChat(clientId, conversationId, body.message, {
      jw_client_getter: jwClientGetter(sessionId, manager),
      deps: {
        ...options.agentDeps,
        providerOptions:
          options.agentDeps?.providerOptions ?? providerOptions,
      },
    });
    return sendSse(reply, events, logger);
  });

  app.post(
    "/ai/conversations/:conversation_id/answer",
    async (request, reply) => {
      const params = request.params as { conversation_id: string };
      const body = askUserAnswerSchema.parse(request.body);
      const clientId = clientIdFromRequest(request, reply);

      let pending: PendingQuestion;
      try {
        const [, resolved] = await prepareAnswer(
          clientId,
          params.conversation_id,
        );
        pending = resolved;
      } catch (error) {
        if (error instanceof AgentConversationNotFound) {
          return sendError(reply, 404, error.message);
        }
        if (error instanceof AgentConversationConflict) {
          return sendError(reply, 409, error.message);
        }
        throw error;
      }

      const sessionId = ensureSessionId(request, reply);
      const events = resumeChat(
        clientId,
        params.conversation_id,
        pending,
        body,
        {
          jw_client_getter: jwClientGetter(sessionId, manager),
          deps: {
            ...options.agentDeps,
            providerOptions:
              options.agentDeps?.providerOptions ?? providerOptions,
          },
        },
      );
      return sendSse(reply, events, logger);
    },
  );

  app.delete(
    "/ai/conversations/:conversation_id",
    async (request, reply) => {
      const params = request.params as { conversation_id: string };
      const clientId = clientIdFromRequest(request, reply);
      const deleted = resetConversation(
        clientId,
        params.conversation_id,
      );
      return ok({
        deleted,
        conversation_id: params.conversation_id,
      });
    },
  );
};

// 供测试断言使用（仅内存会话）。
export { getConversation, clearAllConversations };
