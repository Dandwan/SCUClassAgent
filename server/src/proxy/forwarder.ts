/**
 * 教务请求转发器。
 *
 * 对齐原 Python `proxy/forwarder.py`：
 * - `fetchAndRewrite`：GET 教务页面并按需重写 HTML；
 * - `forwardRequest`：转发表单请求，手动跟随重定向、捕获 Cookie；
 * - `detectLoginSuccess`：按旧版规则判断登录是否成功。
 *
 * 重定向语义刻意与旧版一致：302/301 不把 POST 改成 GET（303 才改），
 * 由登录表单提交场景决定，不能用通用 fetch 的默认行为替代。
 */

import { settings } from "../config.js";
import { AppError } from "../lib/errors.js";
import { decodeBuffer } from "../lib/text.js";
import { rewriteHtml } from "./rewriter.js";
import type { JwSessionClient } from "./session.js";
import type { HttpResponse } from "../lib/http.js";

/** 超出最大重定向次数。 */
export class TooManyRedirects extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TooManyRedirects";
  }
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/120.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

function isHtmlContent(contentType: string): boolean {
  return contentType.includes("text/html");
}

/** 获取教务页面并返回重写后的 HTML。 */
export async function fetchAndRewrite(
  client: JwSessionClient,
  url: string,
): Promise<{ html: string; response: HttpResponse }> {
  const response = await client.fetch(url, { followRedirects: false });
  if (response.statusCode >= 400) {
    throw new AppError("教务系统返回错误状态", {
      statusCode: 502,
      details: { statusCode: response.statusCode },
    });
  }

  const contentType = response.headers["content-type"] ?? "";
  const text = decodeBuffer(response.body, contentType);
  const html =
    contentType.includes("text/html") || contentType.includes("text/plain")
      ? rewriteHtml(text, response.url)
      : text;

  return { html, response };
}

export interface ForwardRequestOptions {
  method: string;
  url: string;
  data?: Record<string, unknown> | null;
  headers?: Record<string, string>;
}

export interface ForwardRequestResult {
  html: string;
  status: number;
  /** 最终响应携带的 cookie（名称 → 值），用于登录成功判定。 */
  cookies: Record<string, string>;
  response: HttpResponse;
}

function encodeForm(data: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(data)) {
    params.append(key, value === null || value === undefined ? "" : String(value));
  }
  return params.toString();
}

function cookiesFromResponse(response: HttpResponse): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const header of response.setCookie) {
    const first = header.split(";", 1)[0] ?? "";
    const separator = first.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = first.slice(0, separator).trim();
    if (name) {
      cookies[name] = first.slice(separator + 1).trim();
    }
  }
  return cookies;
}

/**
 * 转发请求到教务系统，跟随重定向，捕获 Cookie。
 *
 * 与旧版一致：POST/PUT/PATCH 且存在表单数据时保持原方法；303 转为 GET；
 * 其余 30x 保留方法与数据继续重试；超过 `MAX_REDIRECTS` 抛 `TooManyRedirects`。
 */
export async function forwardRequest(
  client: JwSessionClient,
  options: ForwardRequestOptions,
): Promise<ForwardRequestResult> {
  const headers: Record<string, string> = {
    ...DEFAULT_HEADERS,
    ...(options.headers ?? {}),
  };

  let currentUrl = client.resolveUrl(options.url);
  let method = options.method.toUpperCase();
  let data = options.data ?? null;
  let redirects = 0;

  while (redirects < settings.maxRedirects) {
    const hasFormData = data !== null && Object.keys(data).length > 0;
    const response =
      (method === "POST" || method === "PUT" || method === "PATCH") &&
      hasFormData
        ? await client.fetch(currentUrl, {
            method,
            headers: {
              ...headers,
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: encodeForm(data!),
            followRedirects: false,
          })
        : await client.fetch(currentUrl, {
            method: "GET",
            headers,
            followRedirects: false,
          });

    const status = response.statusCode;

    if (REDIRECT_STATUS.has(status)) {
      const location = response.headers.location;
      if (!location) {
        break;
      }
      currentUrl = new URL(location, currentUrl).toString();
      redirects += 1;
      if (status === 303) {
        method = "GET";
        data = null;
      }
      continue;
    }

    const contentType = response.headers["content-type"] ?? "";
    const text = decodeBuffer(response.body, contentType);
    const html = isHtmlContent(contentType)
      ? rewriteHtml(text, response.url)
      : text;

    return {
      html,
      status,
      cookies: cookiesFromResponse(response),
      response,
    };
  }

  throw new TooManyRedirects(
    `Exceeded max redirects (${settings.maxRedirects}) for ${options.url}`,
  );
}

const LOGIN_ENDPOINT_MARKERS = ["j_spring_security_check", "/login?"];

const FAILURE_URL_MARKERS = [
  "errorCode=",
  "error=",
  "login?error",
  "badCredentials",
  "login?fail",
];

const LOGIN_FORM_MARKERS = [
  'name="j_password"',
  'name="j_username"',
  'id="loginForm"',
  "j_spring_security_check",
];

const FAILURE_BODY_MARKERS = [
  "用户名或密码不正确",
  "密码错误",
  "用户名错误",
  "账号或密码错误",
  "登录失败",
  "验证码错误",
  "badCredentials",
];

const LOGIN_SUCCESS_KEYWORDS = ["选课", "我的课表", "已选课程", "课余量", "课程信息"];

/**
 * 检测登录是否成功。
 *
 * 先做失败检测（优先级最高），再按任一正向指标判定：
 * 1. URL 离开认证域名进入教务域名且无错误标记；
 * 2. Cookie 中存在 session/token 类字段；
 * 3. 响应正文包含选课/课表关键词。
 */
export function detectLoginSuccess(
  response: HttpResponse,
  cookies: Record<string, string>,
): boolean {
  const url = response.url;

  for (const marker of LOGIN_ENDPOINT_MARKERS) {
    if (url.includes(marker)) {
      return false;
    }
  }
  for (const marker of FAILURE_URL_MARKERS) {
    if (url.includes(marker)) {
      return false;
    }
  }

  const body = decodeBuffer(response.body, response.headers["content-type"]);

  if (LOGIN_FORM_MARKERS.some((marker) => body.includes(marker))) {
    return false;
  }
  if (FAILURE_BODY_MARKERS.some((marker) => body.includes(marker))) {
    return false;
  }

  // 方法 1：离开认证域名，进入教务域名（登录页也在 zhjw，需排除 /login）。
  const onAuthDomain = ["ua.scu.edu.cn", "sso.scu.edu.cn", "cas.scu.edu.cn"].some(
    (domain) => url.includes(domain),
  );
  if (!onAuthDomain && url.includes("zhjw.scu.edu.cn")) {
    if (
      !url.includes("/login") ||
      url.replace(/\/+$/, "").endsWith("/student")
    ) {
      return true;
    }
  }

  // 方法 2：Cookie 中存在 session 类型 token。
  for (const name of Object.keys(cookies)) {
    const lower = name.toLowerCase();
    if (
      ["session", "token", "jsession", "sid", "auth"].some((token) =>
        lower.includes(token),
      )
    ) {
      return true;
    }
  }

  // 方法 3：正文包含选课关键词。
  if (LOGIN_SUCCESS_KEYWORDS.some((keyword) => body.includes(keyword))) {
    return true;
  }

  return false;
}
