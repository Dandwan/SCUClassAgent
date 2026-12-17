import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import {
  clearAllConversations,
  getConversation,
  prepareChat,
  type AgentRuntimeDeps,
  type NormalizedChunk,
  type StreamChatFn,
} from "../src/ai/agent.js";
import {
  activateProvider,
  createProvider,
  type ProviderStoreOptions,
} from "../src/ai/providers.js";
import { PlanStore } from "../src/plans/store.js";
import { PlanTools } from "../src/plans/tools.js";
import { aiRoutes } from "../src/routers/ai.js";

const HEADERS = { "x-client-id": "client-ai-router-0001" };
const CID = HEADERS["x-client-id"];
const FAKE_KEY = "unit-test-router-key-abc123";

// ── 假流 ─────────────────────────────────────────────────────

function scriptedStream(rounds: NormalizedChunk[][]): StreamChatFn {
  let calls = 0;
  return () => {
    const index = Math.min(calls, rounds.length - 1);
    calls += 1;
    const chunks = rounds[index] ?? [];
    return (async function* () {
      for (const chunk of chunks) {
        yield chunk;
      }
    })();
  };
}

function textRound(text = "好的"): NormalizedChunk[] {
  return [
    { type: "content", text },
    { type: "finish", reason: "stop" },
  ];
}

function askRound(question = "你喜欢早八吗？"): NormalizedChunk[] {
  const args = JSON.stringify({
    question,
    options: [
      { id: "yes", label: "接受" },
      { id: "no", label: "不接受" },
    ],
    allow_multiple: false,
  });
  return [
    {
      type: "tool_call_delta",
      index: 0,
      id: "call_ask_1",
      function: { name: "ask_user", arguments: args },
    },
    { type: "finish", reason: "tool_calls" },
  ];
}

// ── 夹具 ─────────────────────────────────────────────────────

let tempDir: string;
let app: FastifyInstance;
let providerOptions: ProviderStoreOptions;
let streamImpl: StreamChatFn;

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: HEADERS,
    payload: payload as object | undefined,
  });
}

async function createActiveProvider(
  options: ProviderStoreOptions = providerOptions,
): Promise<string> {
  const provider = await createProvider(
    CID,
    {
      name: "测试上游",
      base_url: "https://api.example.com/v1",
      model: "model-test",
      api_key: FAKE_KEY,
    },
    options,
  );
  await activateProvider(CID, provider.id, options);
  return provider.id;
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-ai-router-"));
  clearAllConversations();
  providerOptions = {
    filePath: join(tempDir, "ai", "ai_providers.json"),
    keyPath: join(tempDir, "ai", "ai_master.key"),
    logger: { warn() {} },
  };

  const planStore = new PlanStore({
    baseDir: join(tempDir, "plans"),
    logger: { warn() {} },
  });
  const planTools = new PlanTools({
    store: planStore,
    fetchAvailableCourses: async () => [],
    scheduleItems: async () => [],
    resolvePlanItem: async () => null,
  });
  streamImpl = scriptedStream([textRound("你好")]);
  const agentDeps: AgentRuntimeDeps = {
    providerOptions,
    planStore,
    planTools,
    ratingsStore: { getData: async () => null },
    resolvePlanItem: async () => null,
    streamChat: (provider, payload) => streamImpl(provider, payload),
    logger: { warn() {}, error() {} },
  };

  const manager = {
    isLoggedIn: async (): Promise<boolean> => false,
    getOrCreate: async (): Promise<unknown> => ({}),
  };

  app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(aiRoutes, {
    prefix: "/api",
    providerOptions,
    agentDeps,
    manager,
    logger: { warn() {}, error() {} },
  });
  await app.ready();

  await createActiveProvider();
});

afterEach(async () => {
  clearAllConversations();
  await app.close();
  await rm(tempDir, { recursive: true, force: true });
});

// ── SSE 对话 ─────────────────────────────────────────────────

describe("AI 聊天 SSE", () => {
  it("聊天流按顺序输出 start/delta/done 且不含 Key", async () => {
    streamImpl = scriptedStream([textRound("你好")]);
    const response = await request("POST", "/api/ai/chat", {
      conversation_id: "conv-http",
      message: "hi",
    });
    expect(response.statusCode).toBe(200);
    const body = response.body;
    expect(body).toContain("event: start");
    expect(body).toContain("event: delta");
    expect(body).toContain("event: done");
    expect(body).not.toContain(FAKE_KEY);
  });

  it("无效消息体返回 422", async () => {
    const response = await request("POST", "/api/ai/chat", {
      conversation_id: "conv-empty",
      message: "",
    });
    expect(response.statusCode).toBe(422);
  });

  it("回答不存在会话返回 404，存在但无 pending 返回 409", async () => {
    const missing = await request(
      "POST",
      "/api/ai/conversations/conv-missing/answer",
      { text: "x" },
    );
    expect(missing.statusCode).toBe(404);

    prepareChat(CID, "conv-idle");
    const idle = await request(
      "POST",
      "/api/ai/conversations/conv-idle/answer",
      { text: "x" },
    );
    expect(idle.statusCode).toBe(409);
  });

  it("pending 时再次聊天返回 409", async () => {
    streamImpl = scriptedStream([askRound(), textRound()]);
    const first = await request("POST", "/api/ai/chat", {
      conversation_id: "conv-pending",
      message: "hi",
    });
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain("event: ask_user");

    const second = await request("POST", "/api/ai/chat", {
      conversation_id: "conv-pending",
      message: "再问",
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toContain("待回答的问题");
  });

  it("回答恢复后再次回答 409", async () => {
    streamImpl = scriptedStream([askRound(), textRound("继续")]);
    const first = await request("POST", "/api/ai/chat", {
      conversation_id: "conv-answer",
      message: "hi",
    });
    expect(first.body).toContain("event: ask_user");

    const resumed = await request(
      "POST",
      "/api/ai/conversations/conv-answer/answer",
      { option_ids: ["evening"] },
    );
    expect(resumed.statusCode).toBe(200);
    expect(resumed.body).toContain("event: done");
    expect(resumed.body).not.toContain(FAKE_KEY);

    const again = await request(
      "POST",
      "/api/ai/conversations/conv-answer/answer",
      { text: "重复回答" },
    );
    expect(again.statusCode).toBe(409);
  });

  it("删除会话清空状态", async () => {
    streamImpl = scriptedStream([askRound(), textRound()]);
    await request("POST", "/api/ai/chat", {
      conversation_id: "conv-reset",
      message: "hi",
    });
    expect(getConversation(CID, "conv-reset")).not.toBeNull();

    const response = await request(
      "DELETE",
      "/api/ai/conversations/conv-reset",
    );
    expect(response.statusCode).toBe(200);
    expect(response.json().data.deleted).toBe(true);
    expect(getConversation(CID, "conv-reset")).toBeNull();
  });
});

// ── 真实 HTTP（回归：SSE 不得因 request.raw close 被提前销毁）──

describe("AI 聊天 SSE（真实 HTTP）", () => {
  it("真实 HTTP POST 返回 200、event-stream 且完整输出 start/done", async () => {
    streamImpl = scriptedStream([textRound("真实 HTTP 你好")]);
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("无法获取测试监听的随机端口");
    }

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/ai/chat`,
      {
        method: "POST",
        headers: { ...HEADERS, "content-type": "application/json" },
        body: JSON.stringify({
          conversation_id: "conv-real-http",
          message: "hi",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const body = await response.text();
    expect(body).toContain("event: start");
    expect(body).toContain("event: done");
    expect(body).not.toContain(FAKE_KEY);
  });
});

// ── 上游 CRUD 与连接测试 ─────────────────────────────────────

describe("AI 上游路由", () => {
  it("列表脱敏且不包含 Key", async () => {
    const response = await request("GET", "/api/ai/providers");
    expect(response.statusCode).toBe(200);
    const providers = response.json().data as Array<Record<string, unknown>>;
    expect(providers).toHaveLength(1);
    expect(providers[0]!.has_api_key).toBe(true);
    expect(response.body).not.toContain(FAKE_KEY);
  });

  it("空更新返回 400，未知上游返回 404", async () => {
    const providerId = (
      await request("GET", "/api/ai/providers")
    ).json().data[0].id as string;

    const empty = await request(
      "PATCH",
      `/api/ai/providers/${providerId}`,
      {},
    );
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toBe("没有可更新的字段");

    const unknown = await request(
      "PATCH",
      "/api/ai/providers/not-found",
      { name: "x" },
    );
    expect(unknown.statusCode).toBe(404);

    const update = await request(
      "PATCH",
      `/api/ai/providers/${providerId}`,
      { name: "改名上游" },
    );
    expect(update.statusCode).toBe(200);
    expect(update.json().data.name).toBe("改名上游");
  });

  it("删除与启用未知上游返回 404", async () => {
    const deleted = await request(
      "DELETE",
      "/api/ai/providers/not-found",
    );
    expect(deleted.statusCode).toBe(404);
    const activated = await request(
      "POST",
      "/api/ai/providers/not-found/activate",
    );
    expect(activated.statusCode).toBe(404);
  });

  it("连接测试缺少目标返回 400", async () => {
    const response = await request("POST", "/api/ai/providers/test", {});
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("请提供 base_url 与 model");
  });

  it("连接测试使用注入 fetch 且识别原生 tools", async () => {
    const providerId = (
      await request("GET", "/api/ai/providers")
    ).json().data[0].id as string;
    const probeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  { id: "call-1", function: { name: "noop" } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const probeApp = createBaseApp({ cookieSecret: "test-secret" });
    await probeApp.register(aiRoutes, {
      prefix: "/api",
      providerOptions,
      probeFetch,
      manager: {
        isLoggedIn: async () => false,
        getOrCreate: async () => ({}),
      },
      logger: { warn() {}, error() {} },
    });
    await probeApp.ready();
    try {
      const response = await probeApp.inject({
        method: "POST",
        url: "/api/ai/providers/test",
        headers: HEADERS,
        payload: { provider_id: providerId },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.ok).toBe(true);
      expect(response.json().data.supports_tools).toBe(true);
    } finally {
      await probeApp.close();
    }
  });

  it("主密钥不可用时新建上游返回 500", async () => {
    const badKeyPath = join(tempDir, "ai", "badkey");
    await mkdir(badKeyPath, { recursive: true });
    const brokenOptions: ProviderStoreOptions = {
      filePath: join(tempDir, "ai-broken", "ai_providers.json"),
      keyPath: badKeyPath,
      logger: { warn() {} },
    };
    const brokenApp = createBaseApp({ cookieSecret: "test-secret" });
    await brokenApp.register(aiRoutes, {
      prefix: "/api",
      providerOptions: brokenOptions,
      manager: {
        isLoggedIn: async () => false,
        getOrCreate: async () => ({}),
      },
      logger: { warn() {}, error() {} },
    });
    await brokenApp.ready();
    try {
      const response = await brokenApp.inject({
        method: "POST",
        url: "/api/ai/providers",
        headers: HEADERS,
        payload: {
          name: "坏上游",
          base_url: "https://api.example.com/v1",
          model: "m",
          api_key: FAKE_KEY,
        },
      });
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toBe(
        "API Key 加密保存失败，请检查本机主密钥",
      );
    } finally {
      await brokenApp.close();
    }
  });
});
