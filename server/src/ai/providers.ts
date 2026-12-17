/**
 * AI 上游配置存储与连接测试（任务 012 s7），对齐原 Python `ai/providers.py`
 * 与 `routers/ai.py` 中最小 chat/tools 探测逻辑。
 *
 * 按 `client_id` 隔离地把多个 OpenAI 兼容上游保存到项目外的单个 JSON 文件
 * （默认 `~/.config/scu-course-tool/ai_providers.json`）。文件结构：
 *
 *   { "version": 1, "clients": { "<sha256(client_id)[:32]>": { "providers": [...] } } }
 *
 * 设计要点：
 *
 * - API Key 只保存 Fernet 密文（`api_key_ciphertext`）；对外模型
 *   `AiProviderPublic` 只暴露 `has_api_key`，永不返回明文或密文。
 * - 同一 client 仅一个上游 `enabled`；`activateProvider` 保证互斥。
 * - 写入使用同目录临时文件 + `rename` 原子替换，文件权限 0600、目录 0700。
 * - 同一 client 一把锁，另有一把文件级锁保证共享文件跨 client 安全。
 * - 损坏文件改名为 `.corrupt-<ts>` 后回退空状态，日志不包含配置内容。
 * - 连接测试可注入 `fetch`，测试不访问真实上游；不返回上游原始响应体。
 */

import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { inspect } from "node:util";

import { z } from "zod";

import { settings } from "../config.js";
import { errorMessage } from "../lib/errors.js";
import { sha256Hex } from "../lib/hash.js";
import {
  isNodeError,
  writeJsonFileAtomic,
} from "../lib/json.js";
import { KeyedMutex } from "../lib/lock.js";
import { decryptSecret, encryptSecret } from "./crypto.js";

// ── 数据契约 ─────────────────────────────────────────────────

function cleanBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

const baseUrlSchema = z
  .string()
  .max(500)
  .transform(cleanBaseUrl)
  .pipe(
    z
      .string()
      .min(1, "base_url 不能为空")
      .refine(
        (value) => /^https?:\/\//i.test(value),
        "base_url 必须以 http:// 或 https:// 开头",
      ),
  );

const optionalBaseUrlSchema = z
  .string()
  .max(500)
  .transform(cleanBaseUrl)
  .refine(
    (value) => value === "" || /^https?:\/\//i.test(value),
    "base_url 必须以 http:// 或 https:// 开头",
  )
  .nullable()
  .optional();

const requiredText = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .transform((value) => value.trim())
    .pipe(z.string().min(1, "字段不能为空"));

const optionalText = (maxLength: number) =>
  z
    .string()
    .max(maxLength)
    .transform((value) => value.trim())
    .nullable()
    .optional();

/** 新建上游请求。API Key 仅用于加密落盘。 */
export const aiProviderCreateSchema = z.object({
  name: requiredText(100),
  base_url: baseUrlSchema,
  model: requiredText(200),
  api_key: z
    .string()
    .max(4096)
    .transform((value) => value.trim())
    .nullable()
    .optional(),
});
export type AiProviderCreate = z.infer<typeof aiProviderCreateSchema>;

/** 更新上游请求；未提供的字段保持不变。 */
export const aiProviderUpdateSchema = z.object({
  name: requiredText(100).optional(),
  base_url: baseUrlSchema.optional(),
  model: requiredText(200).optional(),
  api_key: z
    .string()
    .max(4096)
    .transform((value) => value.trim())
    .nullable()
    .optional(),
});
export type AiProviderUpdate = z.infer<typeof aiProviderUpdateSchema>;

/** 连接测试请求：可测试已保存上游，或测试一组临时配置。 */
export const aiProviderTestRequestSchema = z.object({
  provider_id: z.string().nullable().optional(),
  base_url: optionalBaseUrlSchema,
  model: optionalText(200),
  api_key: optionalText(4096),
});
export type AiProviderTestRequest = z.infer<
  typeof aiProviderTestRequestSchema
>;

/** 对外可见的上游模型：绝不包含明文或密文 Key。 */
export interface AiProviderPublic {
  id: string;
  name: string;
  base_url: string;
  model: string;
  enabled: boolean;
  has_api_key: boolean;
  created_at: string;
}

/** 连接测试结果（不含 Key 或上游原始响应）。 */
export interface AiProviderTestResult {
  ok: boolean;
  supports_tools: boolean;
  status_code: number | null;
  message: string;
  latency_ms: number;
}

/** 内部使用：含解密后 API Key，禁止直接序列化到响应。 */
export class ActiveProvider {
  readonly id: string;
  readonly name: string;
  readonly base_url: string;
  readonly model: string;
  readonly #apiKey: string | null;

  constructor(fields: {
    id: string;
    name: string;
    base_url: string;
    model: string;
    api_key: string | null;
  }) {
    this.id = fields.id;
    this.name = fields.name;
    this.base_url = fields.base_url;
    this.model = fields.model;
    this.#apiKey = fields.api_key;
  }

  /** 解密后的 API Key；仅供 Agent / 连接测试内部使用。 */
  get api_key(): string | null {
    return this.#apiKey;
  }

  /** JSON 序列化时绝不包含 Key。 */
  toJSON(): Omit<ActiveProvider, "api_key"> {
    return {
      id: this.id,
      name: this.name,
      base_url: this.base_url,
      model: this.model,
    } as Omit<ActiveProvider, "api_key">;
  }

  /** `util.inspect` 时显式隐藏 Key。 */
  [inspect.custom](): string {
    return `ActiveProvider { id: ${JSON.stringify(this.id)}, name: ${JSON.stringify(
      this.name,
    )}, base_url: ${JSON.stringify(this.base_url)}, model: ${JSON.stringify(
      this.model,
    )}, api_key: [hidden] }`;
  }
}

// ── 异常 ─────────────────────────────────────────────────────

/** 上游不存在。 */
export class ProviderNotFoundError extends Error {
  constructor(message = "上游不存在") {
    super(message);
    this.name = "ProviderNotFoundError";
  }
}

/** 上游配置读写失败。 */
export class ProviderStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ProviderStorageError";
  }
}

/** 请求参数不满足连接测试前置条件（由路由映射为 400）。 */
export class ProviderRequestError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "ProviderRequestError";
  }
}

// ── 并发锁 ───────────────────────────────────────────────────

const providerMutex = new KeyedMutex();

function withProviderLocks<T>(
  clientKey: string,
  filePath: string,
  task: () => Promise<T>,
): Promise<T> {
  return providerMutex.run(`client:${clientKey}`, () =>
    providerMutex.run(`file:${filePath}`, task),
  );
}

// ── 路径与状态 ───────────────────────────────────────────────

export interface ProviderStoreOptions {
  /** 默认读取 `settings.aiProvidersFile`；测试可传固定临时文件。 */
  filePath?: string | (() => string);
  /** 默认读取 `settings.aiMasterKeyPath`。 */
  keyPath?: string | (() => string);
  /** 仅用于损坏隔离告警；默认 console。 */
  logger?: { warn(message: string): void };
}

export interface ProviderTestOptions extends ProviderStoreOptions {
  /** 可注入的 fetch；默认使用全局 fetch。测试绝不访问真实网络。 */
  fetchImpl?: typeof fetch;
  /** 探测超时（毫秒），默认 15000。 */
  timeoutMs?: number;
}

interface ProviderRecord {
  id?: unknown;
  name?: unknown;
  base_url?: unknown;
  model?: unknown;
  api_key_ciphertext?: unknown;
  enabled?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  [key: string]: unknown;
}

interface ProviderState {
  version?: unknown;
  clients: Record<string, unknown>;
  [key: string]: unknown;
}

function resolveValue<T>(value: T | (() => T) | undefined, fallback: T): T {
  if (value === undefined) {
    return fallback;
  }
  return typeof value === "function" ? (value as () => T)() : value;
}

function providersPath(options?: ProviderStoreOptions): string {
  return resolveValue(options?.filePath, settings.aiProvidersFile);
}

function masterKeyPath(options?: ProviderStoreOptions): string {
  return resolveValue(options?.keyPath, settings.aiMasterKeyPath);
}

function loggerOf(options?: ProviderStoreOptions): {
  warn(message: string): void;
} {
  return options?.logger ?? console;
}

function clientKey(clientId: string): string {
  if (!clientId) {
    throw new Error("client_id 不能为空");
  }
  return sha256Hex(clientId).slice(0, 32);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** 对齐 Python `datetime.now(timezone.utc).isoformat()`（微秒 + `+00:00`）。 */
function utcNowIso(): string {
  const now = new Date();
  const pad = (value: number, length = 2): string =>
    String(value).padStart(length, "0");
  const microseconds = `${pad(now.getUTCMilliseconds(), 3)}000`;
  return (
    `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(
      now.getUTCDate(),
    )}T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(
      now.getUTCSeconds(),
    )}.${microseconds}+00:00`
  );
}

function emptyState(): ProviderState {
  return { version: 1, clients: {} };
}

async function quarantine(path: string, logger: LoggerLike): Promise<void> {
  const target = `${path}.corrupt-${Math.floor(Date.now() / 1000)}`;
  try {
    await rename(path, target);
    logger.warn(`AI providers file was corrupt; moved to ${target}`);
  } catch (error) {
    logger.warn(
      `AI providers file is corrupt and could not be moved: ${errorMessage(
        error,
      )}`,
    );
  }
}

interface LoggerLike {
  warn(message: string): void;
}

async function readState(
  path: string,
  logger: LoggerLike,
): Promise<ProviderState> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return emptyState();
    }
    await quarantine(path, logger);
    return emptyState();
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    await quarantine(path, logger);
    return emptyState();
  }
  if (!isPlainObject(data)) {
    await quarantine(path, logger);
    return emptyState();
  }
  if (!isPlainObject(data.clients)) {
    data.clients = {};
  }
  return data as ProviderState;
}

async function writeState(path: string, state: ProviderState): Promise<void> {
  try {
    await writeJsonFileAtomic(path, state);
  } catch (error) {
    throw new ProviderStorageError("无法写入上游配置文件", { cause: error });
  }
}

function clientBucket(
  state: ProviderState,
  key: string,
): { providers: ProviderRecord[] } {
  const clients = state.clients;
  let bucket = clients[key];
  if (!isPlainObject(bucket)) {
    bucket = {};
    clients[key] = bucket;
  }
  const record = bucket as Record<string, unknown>;
  if (!Array.isArray(record.providers)) {
    record.providers = [];
  }
  return record as { providers: ProviderRecord[] };
}

function records(state: ProviderState, key: string): ProviderRecord[] {
  const bucket = state.clients[key];
  if (!isPlainObject(bucket)) {
    return [];
  }
  const raw = bucket.providers;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isPlainObject) as ProviderRecord[];
}

function findRecord(
  items: ProviderRecord[],
  providerId: string,
): ProviderRecord {
  for (const item of items) {
    if (item.id === providerId) {
      return item;
    }
  }
  throw new ProviderNotFoundError("上游不存在");
}

function asString(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function publicOf(record: ProviderRecord): AiProviderPublic {
  return {
    id: asString(record.id),
    name: asString(record.name),
    base_url: asString(record.base_url),
    model: asString(record.model),
    enabled: Boolean(record.enabled),
    has_api_key: Boolean(record.api_key_ciphertext),
    created_at: asString(record.created_at),
  };
}

async function toActive(
  record: ProviderRecord,
  options?: ProviderStoreOptions,
): Promise<ActiveProvider> {
  let apiKey: string | null = null;
  const ciphertext = record.api_key_ciphertext;
  if (ciphertext) {
    apiKey = await decryptSecret(String(ciphertext), masterKeyPath(options));
  }
  return new ActiveProvider({
    id: asString(record.id),
    name: asString(record.name),
    base_url: asString(record.base_url),
    model: asString(record.model),
    api_key: apiKey,
  });
}

// ── 读改写原语 ───────────────────────────────────────────────

async function readRecords(
  clientId: string,
  options?: ProviderStoreOptions,
): Promise<ProviderRecord[]> {
  const path = providersPath(options);
  const key = clientKey(clientId);
  return withProviderLocks(key, path, async () => {
    const state = await readState(path, loggerOf(options));
    return records(state, key);
  });
}

async function mutate<T>(
  clientId: string,
  options: ProviderStoreOptions | undefined,
  mutator: (items: ProviderRecord[]) => T | Promise<T>,
): Promise<T> {
  const path = providersPath(options);
  const key = clientKey(clientId);
  return withProviderLocks(key, path, async () => {
    const state = await readState(path, loggerOf(options));
    const bucket = clientBucket(state, key);
    const result = await mutator(bucket.providers);
    await writeState(path, state);
    return result;
  });
}

// ── 上游 CRUD ────────────────────────────────────────────────

/** 返回当前 client 的全部上游（已脱敏）。 */
export async function listProviders(
  clientId: string,
  options?: ProviderStoreOptions,
): Promise<AiProviderPublic[]> {
  const items = await readRecords(clientId, options);
  return items.map(publicOf);
}

/** 新建上游；API Key 若提供则加密落盘。 */
export async function createProvider(
  clientId: string,
  payload: AiProviderCreate,
  options?: ProviderStoreOptions,
): Promise<AiProviderPublic> {
  const ciphertext = payload.api_key
    ? await encryptSecret(payload.api_key, masterKeyPath(options))
    : null;
  const now = utcNowIso();
  const record: ProviderRecord = {
    id: randomUUID().replace(/-/g, ""),
    name: payload.name,
    base_url: payload.base_url,
    model: payload.model,
    api_key_ciphertext: ciphertext,
    enabled: false,
    created_at: now,
    updated_at: now,
  };

  await mutate(clientId, options, (items) => {
    items.push(record);
    return record;
  });
  return publicOf(record);
}

/**
 * 更新上游字段；仅更新显式提供的字段。
 * `api_key` 提供时替换，空字符串表示清除。
 */
export async function updateProvider(
  clientId: string,
  providerId: string,
  payload: AiProviderUpdate,
  options?: ProviderStoreOptions,
): Promise<AiProviderPublic> {
  const updates: Partial<ProviderRecord> = {};
  for (const name of ["name", "base_url", "model"] as const) {
    const value = payload[name];
    if (value !== undefined && value !== null) {
      updates[name] = value;
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, "api_key")) {
    updates.api_key_ciphertext = payload.api_key
      ? await encryptSecret(payload.api_key, masterKeyPath(options))
      : null;
  }

  const record = await mutate(clientId, options, (items) => {
    const target = findRecord(items, providerId);
    Object.assign(target, updates);
    target.updated_at = utcNowIso();
    return target;
  });
  return publicOf(record);
}

/** 删除上游；若删除的是 active，则允许 client 暂时没有 active。 */
export async function deleteProvider(
  clientId: string,
  providerId: string,
  options?: ProviderStoreOptions,
): Promise<boolean> {
  return mutate(clientId, options, (items) => {
    for (let index = 0; index < items.length; index += 1) {
      if (items[index].id === providerId) {
        items.splice(index, 1);
        return true;
      }
    }
    throw new ProviderNotFoundError("上游不存在");
  });
}

/** 启用指定上游，并关闭同 client 的其他上游。 */
export async function activateProvider(
  clientId: string,
  providerId: string,
  options?: ProviderStoreOptions,
): Promise<AiProviderPublic> {
  const record = await mutate(clientId, options, (items) => {
    const target = findRecord(items, providerId);
    for (const item of items) {
      item.enabled = item === target;
    }
    target.updated_at = utcNowIso();
    return target;
  });
  return publicOf(record);
}

/** 返回当前启用的上游（含解密后的 Key）；仅供 Agent 内部使用。 */
export async function getActiveProvider(
  clientId: string,
  options?: ProviderStoreOptions,
): Promise<ActiveProvider | null> {
  for (const record of await readRecords(clientId, options)) {
    if (record.enabled) {
      return toActive(record, options);
    }
  }
  return null;
}

/** 返回指定上游（含解密后的 Key）；仅供连接测试等内部流程使用。 */
export async function getProviderConfig(
  clientId: string,
  providerId: string,
  options?: ProviderStoreOptions,
): Promise<ActiveProvider> {
  for (const record of await readRecords(clientId, options)) {
    if (record.id === providerId) {
      return toActive(record, options);
    }
  }
  throw new ProviderNotFoundError("上游不存在");
}

// ── 连接测试（最小 chat/tools 探测）───────────────────────────

/** 连接测试超时（毫秒）。 */
export const PROBE_TIMEOUT_MS = 15000;

const STATUS_MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  400: "上游拒绝请求，请检查模型与参数",
  401: "认证失败，请检查 API Key",
  403: "无权访问该上游",
  404: "接口不存在，请检查 base_url",
  429: "上游限流，请稍后重试",
});

/**
 * 判断上游是否**明确**表示不支持原生 tools：仅 400/422 且响应体同时包含
 * `not supported`/`does not support` 与 `tool`/`function`。普通参数错误
 * （如 `Invalid tools parameter`）不算明确不支持。
 */
export function isExplicitToolsUnsupported(
  status: number,
  body: string,
): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  const text = (body || "").toLowerCase();
  const unsupported =
    text.includes("not supported") || text.includes("does not support");
  const mentionsTools = text.includes("tool") || text.includes("function");
  return unsupported && mentionsTools;
}

/** 强制模型调用一个无副作用的 noop 工具，用于探测原生 tools 支持。 */
export function probePayload(model: string): Record<string, unknown> {
  return {
    model,
    messages: [
      {
        role: "user",
        content: "请调用 noop 工具，把参数 ping 设为 ok。",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "noop",
          description: "无副作用探测工具",
          parameters: {
            type: "object",
            properties: { ping: { type: "string" } },
            required: ["ping"],
          },
        },
      },
    ],
    tool_choice: { type: "function", function: { name: "noop" } },
    max_tokens: 32,
    temperature: 0,
    stream: false,
  };
}

function hasToolCall(payload: unknown): boolean {
  if (!isPlainObject(payload)) {
    return false;
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return false;
  }
  const first = choices[0];
  if (!isPlainObject(first)) {
    return false;
  }
  const message = first.message;
  if (!isPlainObject(message)) {
    return false;
  }
  const toolCalls = message.tool_calls;
  return Array.isArray(toolCalls) && toolCalls.length > 0;
}

function elapsedMs(started: number): number {
  return Math.trunc(performance.now() - started);
}

/**
 * 对上游做一次最小 chat/tools 探测；不返回上游原始响应。
 * `fetchImpl` 可注入，测试不访问真实网络。
 */
export async function probeTools(
  baseUrl: string,
  model: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<AiProviderTestResult> {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(probePayload(model)),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    return {
      ok: false,
      supports_tools: false,
      status_code: null,
      message: aborted ? "连接超时" : "无法连接到上游",
      latency_ms: elapsedMs(started),
    };
  } finally {
    clearTimeout(timer);
  }

  if (response.status !== 200) {
    let body = "";
    try {
      body = (await response.text()).slice(0, 2000);
    } catch {
      body = "";
    }
    const latency = elapsedMs(started);
    const explicitlyUnsupported = isExplicitToolsUnsupported(
      response.status,
      body,
    );
    return {
      ok: false,
      supports_tools: false,
      status_code: response.status,
      message: explicitlyUnsupported
        ? "上游明确不支持原生 tools"
        : (STATUS_MESSAGES[response.status] ??
          `上游返回 HTTP ${response.status}`),
      latency_ms: latency,
    };
  }
  const latency = elapsedMs(started);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      ok: false,
      supports_tools: false,
      status_code: response.status,
      message: "上游返回了非 JSON 响应",
      latency_ms: latency,
    };
  }

  const supportsTools = hasToolCall(payload);
  return {
    ok: true,
    supports_tools: supportsTools,
    status_code: response.status,
    message: supportsTools
      ? "连接成功，支持原生 tools"
      : "上游可访问，但未返回工具调用（未明确表示不支持原生 tools）",
    latency_ms: latency,
  };
}

/** 解析连接测试目标：优先使用显式配置，缺省回退到已保存上游。 */
export async function resolveTestTarget(
  clientId: string,
  request: AiProviderTestRequest,
  options?: ProviderStoreOptions,
): Promise<{ base_url: string; model: string; api_key: string | null } | null> {
  let baseUrl = request.base_url ?? null;
  let model = request.model ?? null;
  let apiKey = request.api_key ?? null;
  if (request.provider_id) {
    const config = await getProviderConfig(
      clientId,
      request.provider_id,
      options,
    );
    baseUrl = baseUrl || config.base_url;
    model = model || config.model;
    if (apiKey === null) {
      apiKey = config.api_key;
    }
  }
  if (!baseUrl || !model) {
    return null;
  }
  return { base_url: baseUrl, model, api_key: apiKey };
}

/**
 * 用已保存或临时配置做一次最小 chat/tools 探测。
 *
 * 前置条件不满足时抛出 `ProviderRequestError`（路由映射为 400）；
 * 上游不存在抛 `ProviderNotFoundError`，Key 解密失败抛 `SecretDecryptError`。
 */
export async function testProviderConnection(
  clientId: string,
  request: AiProviderTestRequest,
  options?: ProviderTestOptions,
): Promise<AiProviderTestResult> {
  const target = await resolveTestTarget(clientId, request, options);
  if (target === null) {
    throw new ProviderRequestError(
      "请提供 base_url 与 model，或选择已保存的上游",
    );
  }
  if (!target.api_key) {
    throw new ProviderRequestError("未提供 API Key，无法测试连接");
  }
  return probeTools(
    target.base_url,
    target.model,
    target.api_key,
    options?.fetchImpl ?? fetch,
    options?.timeoutMs ?? PROBE_TIMEOUT_MS,
  );
}
