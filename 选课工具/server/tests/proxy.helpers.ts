/**
 * 代理测试共用工具：构造 HttpResponse 与可注入的 mock 请求函数。
 * 不访问真实网络。
 */

import type {
  HttpRequestOptions,
  HttpResponse,
} from "../src/lib/http.js";
import type { SessionRequestFn } from "../src/proxy/session.js";

export function mockResponse(
  url: string,
  init: Partial<HttpResponse> = {},
): HttpResponse {
  return {
    statusCode: 200,
    headers: {},
    body: Buffer.alloc(0),
    url,
    setCookie: [],
    ...init,
  };
}

export type MockResult = Record<string, unknown>;
export type MockHandler = (
  url: string,
  options: HttpRequestOptions,
) => MockResult | Promise<MockResult>;

/** 把同步/异步 handler 包装成返回完整 HttpResponse 的请求函数。 */
export function createMockRequestFn(
  handler: MockHandler,
): SessionRequestFn {
  return async (url, options) => {
    const result = await handler(url, options);
    return mockResponse(url, result as Partial<HttpResponse>);
  };
}

/** 从响应头中取第一个 `sid` cookie（name=value 部分）。 */
export function sidCookieHeader(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  const values = Array.isArray(raw)
    ? raw.map(String)
    : raw === undefined
      ? []
      : [String(raw)];
  const sid = values.find((value) => value.startsWith("sid="));
  return sid ? (sid.split(";", 1)[0] ?? "") : "";
}
