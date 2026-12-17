/**
 * undici HTTP 请求封装。
 *
 * 对齐原 Python httpx 用法：
 * - 仅教务白名单域名放宽 TLS 校验（`rejectUnauthorized: false`）；
 * - 默认手动跟随重定向，并受 `MAX_REDIRECTS` 限制；
 * - 请求超时映射为可读上游错误；
 * - 提供按 Content-Type 解码文本的便捷方法。
 */

import { Agent, request, type Dispatcher } from "undici";

import { settings } from "../config.js";
import { AppError } from "./errors.js";
import { decodeBuffer } from "./text.js";

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  /** 超时毫秒数，默认 `PROXY_TIMEOUT * 1000`。 */
  timeoutMs?: number;
  /** 最大重定向次数，默认 `MAX_REDIRECTS`。 */
  maxRedirects?: number;
  /** 允许放宽 TLS 校验的域名，默认教务白名单。 */
  allowedDomains?: readonly string[];
  signal?: AbortSignal;
  /** 是否跟随重定向，默认 true（手动实现）。 */
  followRedirects?: boolean;
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
  url: string;
  /**
   * 原始 `Set-Cookie` 头列表（未合并）。
   *
   * `headers["set-cookie"]` 在合并时会破坏 Expires 中的逗号，因此单独保留
   * 每一条头，供会话 CookieJar 逐条解析。
   */
  setCookie: string[];
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

let jwAgent: Agent | undefined;
let secureAgent: Agent | undefined;

export function hostnameFromUrl(target: string): string | null {
  try {
    return new URL(target).hostname;
  } catch {
    return null;
  }
}

/** 域名白名单判断：精确匹配或子域匹配（与 Python `is_domain_allowed` 一致）。 */
export function isAllowedDomain(
  target: string,
  allowedDomains: readonly string[] = settings.jwAllowedDomains,
): boolean {
  const host = (hostnameFromUrl(target) ?? target).toLowerCase();
  return allowedDomains.some(
    (domain) =>
      host === domain.toLowerCase() || host.endsWith(`.${domain.toLowerCase()}`),
  );
}

/** 按目标域名选择 dispatcher：教务域名放宽 TLS，其余保持默认校验。 */
export function dispatcherForUrl(
  target: string,
  allowedDomains: readonly string[] = settings.jwAllowedDomains,
): Dispatcher {
  if (isAllowedDomain(target, allowedDomains)) {
    jwAgent ??= new Agent({ connect: { rejectUnauthorized: false } });
    return jwAgent;
  }
  secureAgent ??= new Agent();
  return secureAgent;
}

/** 关闭并释放共享 Agent（优雅退出时调用）。 */
export async function closeHttpAgents(): Promise<void> {
  const agents = [jwAgent, secureAgent];
  jwAgent = undefined;
  secureAgent = undefined;
  await Promise.all(agents.map((agent) => agent?.close()));
}

function rawSetCookieHeaders(
  headers: Dispatcher.ResponseData["headers"],
): string[] {
  const value = headers["set-cookie"];
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function normalizeHeaders(
  headers: Dispatcher.ResponseData["headers"],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    result[name.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
  }
  return result;
}

function mapRequestError(error: unknown, target: string): AppError {
  if (error instanceof AppError) {
    return error;
  }
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "TimeoutError" || /timed?\s*out|timeout/i.test(message)) {
    return new AppError("上游请求超时", {
      statusCode: 502,
      cause: error,
      details: { url: target },
    });
  }
  if (name === "AbortError") {
    return new AppError("请求已取消", {
      statusCode: 502,
      cause: error,
      details: { url: target },
    });
  }
  return new AppError("上游连接失败", {
    statusCode: 502,
    cause: error,
    details: { url: target },
  });
}

/**
 * 发起 HTTP 请求并读取完整响应体。
 * 重定向默认手动跟随；303 或 301/302 的 POST 会转为 GET。
 */
export async function httpRequest(
  target: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponse> {
  const maxRedirects = options.maxRedirects ?? settings.maxRedirects;
  const timeoutMs = options.timeoutMs ?? settings.proxyTimeout * 1000;
  const allowedDomains = options.allowedDomains ?? settings.jwAllowedDomains;

  let currentUrl = target;
  let currentMethod = (options.method ??
    "GET").toUpperCase() as Dispatcher.HttpMethod;
  let currentBody = options.body;

  for (let redirects = 0; ; redirects += 1) {
    const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
    if (options.signal) {
      signals.push(options.signal);
    }
    const signal =
      signals.length === 1 ? signals[0]! : AbortSignal.any(signals);

    let response: Dispatcher.ResponseData;
    try {
      response = await request(currentUrl, {
        method: currentMethod,
        headers: options.headers,
        body: currentBody,
        dispatcher: dispatcherForUrl(currentUrl, allowedDomains),
        signal,
      });
    } catch (error) {
      throw mapRequestError(error, currentUrl);
    }

    const body = Buffer.from(await response.body.arrayBuffer());
    const headers = normalizeHeaders(response.headers);

    if (
      options.followRedirects !== false &&
      REDIRECT_STATUS.has(response.statusCode) &&
      headers.location
    ) {
      if (redirects >= maxRedirects) {
        throw new AppError("上游重定向次数过多", { statusCode: 502 });
      }
      if (
        response.statusCode === 303 ||
        ((response.statusCode === 301 || response.statusCode === 302) &&
          currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
      }
      currentUrl = new URL(headers.location, currentUrl).toString();
      continue;
    }

    return {
      statusCode: response.statusCode,
      headers,
      body,
      url: currentUrl,
      setCookie: rawSetCookieHeaders(response.headers),
    };
  }
}

export interface HttpTextResponse extends Omit<HttpResponse, "body"> {
  body: string;
}

/** 请求并按 Content-Type 解码文本（UTF-8 优先，GB18030 回退）。 */
export async function httpRequestText(
  target: string,
  options: HttpRequestOptions = {},
): Promise<HttpTextResponse> {
  const response = await httpRequest(target, options);
  return {
    ...response,
    body: decodeBuffer(response.body, response.headers["content-type"]),
  };
}

/** 请求并解析 JSON。 */
export async function httpRequestJson<T>(
  target: string,
  options: HttpRequestOptions = {},
): Promise<T> {
  const response = await httpRequestText(target, options);
  try {
    return JSON.parse(response.body) as T;
  } catch (error) {
    throw new AppError("上游返回了非法 JSON", {
      statusCode: 502,
      cause: error,
      details: { url: response.url },
    });
  }
}
