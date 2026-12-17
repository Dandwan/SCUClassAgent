/**
 * AI 上游存储与连接测试（任务 012 s7）。
 *
 * 移植 `backend/tests/test_ai_providers.py` 的存储与连接测试用例，并按
 * s7 边界把原路由级 HTTP 断言下沉到服务层（状态码映射由 s9 `routers/ai.ts`
 * 负责）：
 *
 * - 多上游 CRUD、单 active、删除 active 后无 active、GET 脱敏、client 隔离、
 *   并发原子写、文件权限、损坏文件隔离、主密钥更换后的可读解密失败；
 * - 连接测试使用注入 fetch，覆盖支持/不支持 tools、401、显式配置、缺 Key
 *   与缺目标；测试中的 Key 均为占位值，绝不访问真实上游。
 * - 更新请求为空对象时 schema 解析结果为空（s9 路由据此返回 400）；
 *   非法 base_url 由 schema 拒绝（s9 路由映射 422）。
 */

import { inspect } from "node:util";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SecretDecryptError, ensureMasterKey } from "../src/ai/crypto.js";
import {
  activateProvider,
  aiProviderCreateSchema,
  aiProviderTestRequestSchema,
  aiProviderUpdateSchema,
  createProvider,
  deleteProvider,
  getActiveProvider,
  getProviderConfig,
  listProviders,
  probeTools,
  ProviderNotFoundError,
  ProviderRequestError,
  testProviderConnection,
  updateProvider,
  type AiProviderTestResult,
  type ProviderStoreOptions,
} from "../src/ai/providers.js";

const FAKE_KEY = "unit-test-api-key-abc123";
const CLIENT_ID = "client-ai-store-0001";

const tempDirs: string[] = [];
let root: string;
let keyPath: string;
let providersFile: string;

const silentLogger = { warn: (_message: string): void => {} };

function options(overrides: Partial<ProviderStoreOptions> = {}): ProviderStoreOptions {
  return { filePath: providersFile, keyPath, logger: silentLogger, ...overrides };
}

async function makePayload(overrides: Record<string, unknown> = {}) {
  return aiProviderCreateSchema.parse({
    name: "上游 A",
    base_url: "https://api.example.com/v1",
    model: "model-a",
    api_key: FAKE_KEY,
    ...overrides,
  });
}

async function readState(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(providersFile, "utf8")) as Record<
    string,
    unknown
  >;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface FetchHarness {
  fetchImpl: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
}

function fakeFetch(
  handler: (url: string, init: RequestInit) => Promise<Response>,
): FetchHarness {
  const calls: FetchHarness["calls"] = [];
  const impl = (async (...args: Parameters<typeof fetch>) => {
    const [input, init] = args;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as typeof fetch;
  return { fetchImpl: impl, calls };
}

beforeEach(async () => {
  const base = await mkdtemp(join(tmpdir(), "scu-server-ai-providers-"));
  tempDirs.push(base);
  root = join(base, "ai");
  keyPath = join(root, "ai_master.key");
  providersFile = join(root, "ai_providers.json");
});

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("上游存储", () => {
  it("创建返回脱敏模型，文件只保存密文", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    expect(provider.has_api_key).toBe(true);
    expect(provider.enabled).toBe(false);
    expect(provider).not.toHaveProperty("api_key");
    expect(provider).not.toHaveProperty("api_key_ciphertext");
    expect(JSON.stringify(provider)).not.toContain(FAKE_KEY);

    const raw = await readFile(providersFile, "utf8");
    expect(raw).toContain("api_key_ciphertext");
    expect(raw).not.toContain(FAKE_KEY);
  });

  it("文件权限 0600、目录 0700", async () => {
    await createProvider(CLIENT_ID, await makePayload(), options());
    expect((await stat(providersFile)).mode & 0o777).toBe(0o600);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
  });

  it("允许不提供 API Key", async () => {
    const provider = await createProvider(
      CLIENT_ID,
      await makePayload({ api_key: null }),
      options(),
    );
    expect(provider.has_api_key).toBe(false);
  });

  it("更新字段与 Key", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const updated = await updateProvider(
      CLIENT_ID,
      provider.id,
      aiProviderUpdateSchema.parse({
        name: "改名后",
        base_url: "https://b.example.com/",
        model: "model-b",
      }),
      options(),
    );
    expect(updated.name).toBe("改名后");
    expect(updated.base_url).toBe("https://b.example.com");
    expect(updated.model).toBe("model-b");
    expect(updated.has_api_key).toBe(true);

    const newKey = "unit-test-api-key-new456";
    const rotated = await updateProvider(
      CLIENT_ID,
      provider.id,
      aiProviderUpdateSchema.parse({ api_key: newKey }),
      options(),
    );
    expect(rotated.has_api_key).toBe(true);
    await activateProvider(CLIENT_ID, provider.id, options());
    const active = await getActiveProvider(CLIENT_ID, options());
    expect(active?.api_key).toBe(newKey);
  });

  it("空字符串 Key 表示清除", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const updated = await updateProvider(
      CLIENT_ID,
      provider.id,
      aiProviderUpdateSchema.parse({ api_key: "" }),
      options(),
    );
    expect(updated.has_api_key).toBe(false);
  });

  it("更新不存在的上游报错", async () => {
    await expect(
      updateProvider(
        CLIENT_ID,
        "missing",
        aiProviderUpdateSchema.parse({ name: "x" }),
        options(),
      ),
    ).rejects.toBeInstanceOf(ProviderNotFoundError);
  });

  it("同一 client 仅一个 active 上游", async () => {
    const first = await createProvider(
      CLIENT_ID,
      await makePayload({ name: "A" }),
      options(),
    );
    const second = await createProvider(
      CLIENT_ID,
      await makePayload({ name: "B" }),
      options(),
    );

    await activateProvider(CLIENT_ID, first.id, options());
    let listed = await listProviders(CLIENT_ID, options());
    expect(listed.filter((item) => item.enabled)).toHaveLength(1);
    expect(listed.find((item) => item.id === first.id)?.enabled).toBe(true);

    await activateProvider(CLIENT_ID, second.id, options());
    listed = await listProviders(CLIENT_ID, options());
    expect(listed.filter((item) => item.enabled)).toHaveLength(1);
    const flags = new Map(listed.map((item) => [item.id, item.enabled]));
    expect(flags.get(first.id)).toBe(false);
    expect(flags.get(second.id)).toBe(true);

    const active = await getActiveProvider(CLIENT_ID, options());
    expect(active?.id).toBe(second.id);
    expect(active?.api_key).toBe(FAKE_KEY);
    expect(JSON.stringify(active)).not.toContain(FAKE_KEY);
    expect(inspect(active)).not.toContain(FAKE_KEY);
  });

  it("删除 active 后允许没有 active", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    await activateProvider(CLIENT_ID, provider.id, options());
    expect(await getActiveProvider(CLIENT_ID, options())).not.toBeNull();

    expect(await deleteProvider(CLIENT_ID, provider.id, options())).toBe(true);
    expect(await getActiveProvider(CLIENT_ID, options())).toBeNull();
    expect(await listProviders(CLIENT_ID, options())).toEqual([]);
  });

  it("删除不存在的上游报错", async () => {
    await expect(
      deleteProvider(CLIENT_ID, "missing", options()),
    ).rejects.toBeInstanceOf(ProviderNotFoundError);
  });

  it("启用不存在的上游报错", async () => {
    await expect(
      activateProvider(CLIENT_ID, "missing", options()),
    ).rejects.toBeInstanceOf(ProviderNotFoundError);
  });

  it("不同 client 相互隔离", async () => {
    const other = "client-ai-store-other";
    await createProvider(CLIENT_ID, await makePayload({ name: "A" }), options());
    await createProvider(other, await makePayload({ name: "B" }), options());

    expect((await listProviders(CLIENT_ID, options())).map((i) => i.name)).toEqual([
      "A",
    ]);
    expect((await listProviders(other, options())).map((i) => i.name)).toEqual([
      "B",
    ]);
  });

  it("并发创建是原子的", async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        createProvider(
          CLIENT_ID,
          aiProviderCreateSchema.parse({
            name: `上游 ${index}`,
            base_url: "https://api.example.com/v1",
            model: "model-a",
            api_key: `unit-test-key-${index}`,
          }),
          options(),
        ),
      ),
    );
    const listed = await listProviders(CLIENT_ID, options());
    expect(listed).toHaveLength(8);
    const state = await readState();
    expect(Object.keys(state.clients as Record<string, unknown>)).toHaveLength(1);
  });

  it("损坏文件被隔离并回退空状态", async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFile(providersFile, "{not-json", { mode: 0o600 });
    await chmod(providersFile, 0o600);
    expect(await listProviders(CLIENT_ID, options())).toEqual([]);
    const entries = await readdir(root);
    expect(entries.some((name) => name.includes("ai_providers.json.corrupt-"))).toBe(
      true,
    );
  });

  it("主密钥更换后解密失败映射为可读错误", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    await activateProvider(CLIENT_ID, provider.id, options());
    const otherKey = join(root, "other", "ai_master.key");
    await ensureMasterKey(otherKey);
    await expect(
      getActiveProvider(CLIENT_ID, options({ keyPath: otherKey })),
    ).rejects.toBeInstanceOf(SecretDecryptError);
  });

  it("getProviderConfig 返回内部模型且不泄漏 Key 到 JSON", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const config = await getProviderConfig(CLIENT_ID, provider.id, options());
    expect(config.api_key).toBe(FAKE_KEY);
    expect(JSON.stringify(config)).not.toContain(FAKE_KEY);
    expect(inspect(config)).not.toContain(FAKE_KEY);
  });

  it("列表返回字段集合与旧版一致", async () => {
    await createProvider(CLIENT_ID, await makePayload(), options());
    const [item] = await listProviders(CLIENT_ID, options());
    expect(Object.keys(item).sort()).toEqual(
      [
        "base_url",
        "created_at",
        "enabled",
        "has_api_key",
        "id",
        "model",
        "name",
      ].sort(),
    );
    expect(item).not.toHaveProperty("api_key");
    expect(item).not.toHaveProperty("api_key_ciphertext");
  });

  it("更新/启用/删除流程", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const updated = await updateProvider(
      CLIENT_ID,
      provider.id,
      aiProviderUpdateSchema.parse({ name: "新名字" }),
      options(),
    );
    expect(updated.name).toBe("新名字");

    const activated = await activateProvider(CLIENT_ID, provider.id, options());
    expect(activated.enabled).toBe(true);

    expect(await deleteProvider(CLIENT_ID, provider.id, options())).toBe(true);
    expect(await listProviders(CLIENT_ID, options())).toEqual([]);
  });

  it("空更新对象解析为空（供路由返回 400）", () => {
    expect(aiProviderUpdateSchema.parse({})).toEqual({});
  });

  it("非法 base_url 被 schema 拒绝（供路由返回 422）", () => {
    const result = aiProviderCreateSchema.safeParse({
      name: "x",
      base_url: "ftp://example.com",
      model: "m",
      api_key: FAKE_KEY,
    });
    expect(result.success).toBe(false);
  });
});

describe("连接测试", () => {
  it("识别原生 tools 支持", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const harness = fakeFetch(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  type: "function",
                  function: { name: "noop", arguments: "{}" },
                },
              ],
            },
          },
        ],
      }),
    );
    const result = await testProviderConnection(
      CLIENT_ID,
      aiProviderTestRequestSchema.parse({ provider_id: provider.id }),
      { ...options(), fetchImpl: harness.fetchImpl },
    );
    expect(result.ok).toBe(true);
    expect(result.supports_tools).toBe(true);
    expect(result.status_code).toBe(200);
    expect(harness.calls[0].url).toContain("/chat/completions");
    expect(
      (harness.calls[0].init.headers as Record<string, string>).Authorization,
    ).toBe(`Bearer ${FAKE_KEY}`);
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });

  it("可访问但未返回工具调用", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const harness = fakeFetch(async () =>
      jsonResponse({ choices: [{ message: { content: "hi" } }] }),
    );
    const result = await testProviderConnection(
      CLIENT_ID,
      aiProviderTestRequestSchema.parse({ provider_id: provider.id }),
      { ...options(), fetchImpl: harness.fetchImpl },
    );
    expect(result.ok).toBe(true);
    expect(result.supports_tools).toBe(false);
    expect(result.message).toContain("未返回工具调用");
    expect(result.message).not.toContain("明确不支持");
  });

  it("400 且明确不支持 tools 时给出明确提示", async () => {
    const harness = fakeFetch(async () =>
      jsonResponse({ error: { message: "tools is not supported" } }, 400),
    );
    const result = await probeTools(
      "https://api.example.com/v1",
      "model-a",
      FAKE_KEY,
      harness.fetchImpl,
    );
    expect(result.ok).toBe(false);
    expect(result.supports_tools).toBe(false);
    expect(result.status_code).toBe(400);
    expect(result.message).toContain("明确不支持");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });

  it("400 普通参数错误不误判为不支持 tools", async () => {
    const harness = fakeFetch(async () =>
      jsonResponse({ error: { message: "Invalid tools parameter" } }, 400),
    );
    const result = await probeTools(
      "https://api.example.com/v1",
      "model-a",
      FAKE_KEY,
      harness.fetchImpl,
    );
    expect(result.ok).toBe(false);
    expect(result.supports_tools).toBe(false);
    expect(result.message).not.toContain("明确不支持");
    expect(result.message).not.toContain("不支持原生 tools");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });

  it("认证失败安全返回，不含 Key", async () => {
    const provider = await createProvider(CLIENT_ID, await makePayload(), options());
    const harness = fakeFetch(async () =>
      jsonResponse({ error: { message: "bad" } }, 401),
    );
    const result = await testProviderConnection(
      CLIENT_ID,
      aiProviderTestRequestSchema.parse({ provider_id: provider.id }),
      { ...options(), fetchImpl: harness.fetchImpl },
    );
    expect(result.ok).toBe(false);
    expect(result.supports_tools).toBe(false);
    expect(result.status_code).toBe(401);
    expect(result.message).toContain("认证失败");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
  });

  it("支持显式临时配置", async () => {
    const harness = fakeFetch(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              tool_calls: [
                { type: "function", function: { name: "noop" } },
              ],
            },
          },
        ],
      }),
    );
    const result = await testProviderConnection(
      CLIENT_ID,
      aiProviderTestRequestSchema.parse({
        base_url: "https://api.example.com/v1",
        model: "model-direct",
        api_key: "unit-test-api-key-direct",
      }),
      { ...options(), fetchImpl: harness.fetchImpl },
    );
    expect(result.supports_tools).toBe(true);
    const body = JSON.parse(String(harness.calls[0].init.body)) as {
      model: string;
    };
    expect(body.model).toBe("model-direct");
  });

  it("已保存上游缺少 Key 时拒绝", async () => {
    const provider = await createProvider(
      CLIENT_ID,
      await makePayload({ api_key: null }),
      options(),
    );
    await expect(
      testProviderConnection(
        CLIENT_ID,
        aiProviderTestRequestSchema.parse({ provider_id: provider.id }),
        options(),
      ),
    ).rejects.toBeInstanceOf(ProviderRequestError);
  });

  it("缺少 base_url 与 model 时拒绝", async () => {
    await expect(
      testProviderConnection(
        CLIENT_ID,
        aiProviderTestRequestSchema.parse({}),
        options(),
      ),
    ).rejects.toMatchObject({
      name: "ProviderRequestError",
      statusCode: 400,
    });
  });

  it("测试不存在的上游报错", async () => {
    await expect(
      testProviderConnection(
        CLIENT_ID,
        aiProviderTestRequestSchema.parse({ provider_id: "missing" }),
        options(),
      ),
    ).rejects.toBeInstanceOf(ProviderNotFoundError);
  });

  it("超时映射为可读错误", async () => {
    const harness = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const result: AiProviderTestResult = await probeTools(
      "https://api.example.com/v1",
      "model-a",
      FAKE_KEY,
      harness.fetchImpl,
      5,
    );
    expect(result.ok).toBe(false);
    expect(result.message).toBe("连接超时");
  });
});
