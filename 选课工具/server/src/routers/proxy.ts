/**
 * 代理路由 — 教务系统反向代理端点。
 *
 * 对齐原 Python `routers/proxy.py`：
 * - `GET /proxy/login-html`：返回 JSON 包裹的重写登录页 HTML；
 * - `GET /proxy/login`：返回重写后的登录页 HTML（兜底）；
 * - `POST /proxy/submit`：提交登录表单，透传字段并做双 MD5 密码哈希；
 * - `GET /proxy/content`：代理 CSS/JS/图片等资源；
 * - `GET /proxy/browse`：代理浏览教务页面，导航链接保持经代理；
 * - `GET /proxy/status`：登录状态；
 * - `GET /proxy/filter-options`：动态解析院系/类别/校区筛选选项（30 分钟缓存）。
 *
 * 会话标识使用 Fastify 签名 cookie（`sid`，`randomUUID()` 生成）。透明代理
 * catch-all 的转发函数在 `proxy/handler.ts`，注册留给 s10。
 */

import { randomUUID } from "node:crypto";

import * as cheerio from "cheerio";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import { settings } from "../config.js";
import { md5Hex } from "../lib/hash.js";
import type { HttpResponse } from "../lib/http.js";
import { decodeBuffer } from "../lib/text.js";
import type { FilterOption, FilterOptions } from "../models/schemas.js";
import {
  detectLoginSuccess,
  fetchAndRewrite,
  forwardRequest,
  TooManyRedirects,
} from "../proxy/forwarder.js";
import { isDomainAllowed, rewriteHtml } from "../proxy/rewriter.js";
import { clientManager, type JwSessionManager } from "../proxy/session.js";

const FILTER_CACHE_TTL_MS = 30 * 60 * 1000;

// ── 密码哈希（对齐教务登录页 encodePass） ───────────────────────

/** `hex_md5(string, ver)`：ver 非空时追加 `{ver}`，`v6` 映射为 `{Urp602019}`。 */
export function md5WithVersion(text: string, version: string): string {
  const suffix = version
    ? `{${version === "v6" ? "Urp602019" : version}}`
    : "";
  return md5Hex(`${text}${suffix}`);
}

/**
 * 教务登录页 `encodePass()`：
 * `hex_md5(hex_md5(pwd,'v6'), token) + '*' + hex_md5(hex_md5(pwd,''), token)`。
 */
export function hashJwPassword(rawPassword: string, token: string): string {
  const part1 = md5WithVersion(md5WithVersion(rawPassword, "v6"), token);
  const part2 = md5WithVersion(md5WithVersion(rawPassword, ""), token);
  return `${part1}*${part2}`;
}

// ── 会话标识（Fastify 签名 cookie） ────────────────────────────

/** 读取已签名的 `sid`；缺失或签名无效返回 null。 */
export function sessionIdFromRequest(
  request: FastifyRequest,
): string | null {
  const raw = request.cookies?.sid;
  if (!raw) {
    return null;
  }
  const unsigned = request.unsignCookie(raw);
  return unsigned.valid && unsigned.value ? unsigned.value : null;
}

/** 读取或创建会话标识；新建时写入签名 cookie。 */
export function ensureSessionId(
  request: FastifyRequest,
  reply: FastifyReply,
): string {
  const existing = sessionIdFromRequest(request);
  if (existing) {
    return existing;
  }
  const sessionId = randomUUID();
  reply.setCookie("sid", sessionId, {
    signed: true,
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
  return sessionId;
}

// ── 筛选选项解析与兜底 ────────────────────────────────────────

const HARDCODED_FILTER_OPTIONS: FilterOptions = {
  departments: [
    { code: "101", name: "艺术学院" },
    { code: "102", name: "经济学院" },
    { code: "103", name: "法学院" },
    { code: "104", name: "文学与新闻学院" },
    { code: "105", name: "外国语学院" },
    { code: "201", name: "数学学院" },
    { code: "202", name: "物理学院" },
    { code: "203", name: "化学学院" },
    { code: "204", name: "生命科学学院" },
    { code: "205", name: "电子信息学院" },
    { code: "300", name: "高分子科学与工程学院" },
    { code: "301", name: "材料科学与工程学院" },
    { code: "302", name: "机械工程学院" },
    { code: "888", name: "体育学院" },
  ],
  categories: [
    { code: "0", name: "国家统一课" },
    { code: "1", name: "校级公共课" },
    { code: "2", name: "文化素质公选课" },
    { code: "700", name: "通识模块-人文与艺术" },
    { code: "701", name: "通识模块-自然与科技" },
    { code: "702", name: "通识模块-生命与健康" },
    { code: "703", name: "通识模块-智慧与交叉" },
    { code: "704", name: "通识模块-责任与视野" },
    { code: "705", name: "通识教育先导课程" },
    { code: "799", name: "其它" },
  ],
  categories2: [
    { code: "1", name: "跨学科交叉课程" },
    { code: "2", name: "项目制课程" },
    { code: "3", name: "跨学科交叉-项目制课程" },
    { code: "4", name: "通识核心课" },
    { code: "5", name: "美育课程" },
    { code: "6", name: "通识核心课+美育课程" },
  ],
  campuses: [
    { code: "01", name: "望江" },
    { code: "03", name: "江安" },
    { code: "02", name: "华西" },
  ],
};

/** 硬编码筛选选项兜底（教务页面解析失败时使用）。 */
export function hardcodedFilterOptions(): FilterOptions {
  return structuredClone(HARDCODED_FILTER_OPTIONS);
}

function extractOptions(
  $: cheerio.CheerioAPI,
  selectElement: unknown,
): FilterOption[] {
  const $select = $(selectElement as never);
  const options: FilterOption[] = [];
  $select.find("option").each((_index, option) => {
    const $option = $(option);
    const value = $option.attr("value") ?? "";
    if (!value) {
      return;
    }
    options.push({ code: value, name: $option.text().trim() });
  });
  return options;
}

/** 从自由选课页面解析院系/类别/校区下拉。 */
export function parseFilterOptionsFromHtml(html: string): FilterOptions {
  const result: FilterOptions = {
    departments: [],
    categories: [],
    categories2: [],
    campuses: [],
  };
  const $ = cheerio.load(html);
  $("select").each((_index, select) => {
    const $select = $(select);
    const id = $select.attr("id") || $select.attr("name") || "";
    const options = extractOptions($, select);
    if (id === "kkxsh") {
      result.departments = options;
    } else if (id === "kclbdm") {
      result.categories = options;
    } else if (id === "kclbdm2") {
      result.categories2 = options;
    } else if (id === "xqh" && options.length > result.campuses.length) {
      result.campuses = options;
    }
  });
  return result;
}

/** 方案选课页面的校区兜底解析。 */
export function parseCampusesFromHtml(html: string): FilterOption[] {
  const $ = cheerio.load(html);
  let campuses: FilterOption[] = [];
  let found = false;
  $("select").each((_index, select) => {
    if (found) {
      return;
    }
    const $select = $(select);
    const id = $select.attr("id") || $select.attr("name") || "";
    if (id !== "xqh") {
      return;
    }
    campuses = extractOptions($, select);
    found = true;
  });
  return campuses;
}

// ── 筛选选项加载器（代理与课程路由共用） ──────────────────────

export interface FilterOptionsClient {
  fetch(
    target: string,
    options?: { followRedirects?: boolean },
  ): Promise<HttpResponse>;
}

export interface FilterOptionsManager {
  getOrCreate(sessionId: string): Promise<FilterOptionsClient>;
}

export interface FilterOptionsProviderOptions {
  /** 会话管理器；测试可注入仅含 `getOrCreate` 的桩。 */
  manager: FilterOptionsManager;
  /** 缓存时间，默认 30 分钟。 */
  ttlMs?: number;
  /** 教务基地址，默认 `settings.jwBaseUrl`。 */
  baseUrl?: string;
}

/**
 * 动态解析教务选课页面的筛选下拉，并做进程内缓存。
 *
 * 解析失败时回退到上一次成功缓存或硬编码选项；无会话时直接返回硬编码。
 * 与原 Python `_get_filter_options` 语义一致。
 */
export class FilterOptionsProvider {
  private readonly manager: FilterOptionsManager;
  private readonly ttlMs: number;
  private readonly baseUrl: string;
  private cache: { timestamp: number; data: FilterOptions } | null = null;

  constructor(options: FilterOptionsProviderOptions) {
    this.manager = options.manager;
    this.ttlMs = options.ttlMs ?? FILTER_CACHE_TTL_MS;
    this.baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  }

  async get(request: FastifyRequest): Promise<FilterOptions> {
    const now = Date.now();
    if (this.cache && now - this.cache.timestamp < this.ttlMs) {
      return structuredClone(this.cache.data);
    }

    const sessionId = sessionIdFromRequest(request);
    if (!sessionId) {
      return hardcodedFilterOptions();
    }

    try {
      const client = await this.manager.getOrCreate(sessionId);

      // 自由选课页面：院系、类别与（可能的）校区。
      const freeUrl =
        `${this.baseUrl}/student/courseSelect/freeCourse/index` +
        "?fajhh=&fj=0";
      const freeResponse = await client.fetch(freeUrl, {
        followRedirects: false,
      });
      const freeHtml = decodeBuffer(
        freeResponse.body,
        freeResponse.headers["content-type"],
      );
      const result = parseFilterOptionsFromHtml(freeHtml);

      // 自由选课页缺少校区时，从方案选课页面补齐。
      if (result.campuses.length === 0) {
        const planUrl = `${this.baseUrl}/student/courseSelect/planCourse/index`;
        const planResponse = await client.fetch(planUrl, {
          followRedirects: false,
        });
        const planHtml = decodeBuffer(
          planResponse.body,
          planResponse.headers["content-type"],
        );
        result.campuses = parseCampusesFromHtml(planHtml);
      }

      if (
        result.departments.length === 0 &&
        result.categories.length === 0
      ) {
        return this.cache
          ? structuredClone(this.cache.data)
          : hardcodedFilterOptions();
      }

      this.cache = { timestamp: now, data: result };
      return structuredClone(result);
    } catch (error) {
      request.log.warn({ err: error }, "parse filter options failed");
      return this.cache
        ? structuredClone(this.cache.data)
        : hardcodedFilterOptions();
    }
  }
}

// ── 路由 ──────────────────────────────────────────────────────

export interface ProxyRoutesOptions {
  manager?: JwSessionManager;
  /** 筛选选项缓存时间，默认 30 分钟；测试可缩短。 */
  filterCacheTtlMs?: number;
}

export const proxyRoutes: FastifyPluginAsync<ProxyRoutesOptions> = async (
  app,
  options,
) => {
  const manager = options.manager ?? clientManager;
  const filterCacheTtlMs = options.filterCacheTtlMs ?? FILTER_CACHE_TTL_MS;
  const filterOptionsProvider = new FilterOptionsProvider({
    manager,
    ttlMs: filterCacheTtlMs,
  });

  app.get("/proxy/login-html", async (request, reply) => {
    const sessionId = ensureSessionId(request, reply);
    const loginUrl = `${settings.jwBaseUrl}/login`;
    try {
      const client = await manager.getOrCreate(sessionId);
      const { html } = await fetchAndRewrite(client, loginUrl);
      await manager.saveCookies(sessionId);
      return { html };
    } catch (error) {
      request.log.error({ err: error }, "fetch login page failed");
      return reply.code(502).send({
        success: false,
        error: "教务系统暂时无法访问",
      });
    }
  });

  app.get("/proxy/login", async (request, reply) => {
    const sessionId = ensureSessionId(request, reply);
    const loginUrl = `${settings.jwBaseUrl}/login`;
    try {
      const client = await manager.getOrCreate(sessionId);
      const { html } = await fetchAndRewrite(client, loginUrl);
      await manager.saveCookies(sessionId);
      return reply
        .header("content-type", "text/html; charset=utf-8")
        .send(html);
    } catch (error) {
      request.log.error({ err: error }, "fetch login page failed");
      return reply.code(502).send({
        success: false,
        error: "教务系统暂时无法访问",
      });
    }
  });

  app.post<{ Body: Record<string, unknown> }>(
    "/proxy/submit",
    async (request, reply) => {
      const sessionId = sessionIdFromRequest(request);
      if (!sessionId) {
        return reply.code(400).send({
          success: false,
          error: "缺少会话标识，请先访问登录页面",
        });
      }

      const body = request.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length === 0
      ) {
        return reply.code(400).send({
          success: false,
          error: "表单数据为空",
        });
      }

      const data: Record<string, unknown> = { ...body };

      // 查找字段名包含 password 的字段并做教务密码哈希。
      let passwordField: string | null = null;
      for (const key of Object.keys(data)) {
        if (key.toLowerCase().includes("password")) {
          passwordField = key;
          break;
        }
      }
      if (passwordField) {
        const rawPassword = data[passwordField];
        if (rawPassword) {
          const tokenRaw = data.tokenValue;
          const tokenValue = tokenRaw ? String(tokenRaw) : "";
          data[passwordField] = hashJwPassword(
            String(rawPassword),
            tokenValue,
          );
        }
      }

      const loginUrl = `${settings.jwBaseUrl}/j_spring_security_check`;
      await manager.deleteAllCookies();
      const client = await manager.getOrCreate(sessionId);

      try {
        const result = await forwardRequest(client, {
          method: "POST",
          url: loginUrl,
          data,
        });
        await manager.saveCookies(sessionId);

        if (detectLoginSuccess(result.response, result.cookies)) {
          await manager.setLoggedIn(sessionId, true);
          return { success: true };
        }
        return {
          success: false,
          error: "登录失败，请检查用户名和密码",
        };
      } catch (error) {
        if (error instanceof TooManyRedirects) {
          request.log.error({ err: error }, "login redirects exceeded");
          return reply.code(502).send({
            success: false,
            error: "教务系统登录重定向过多，请稍后重试",
          });
        }
        request.log.error({ err: error }, "login submit failed");
        return reply.code(502).send({
          success: false,
          error: "登录请求失败，教务系统暂时无法访问",
        });
      }
    },
  );

  app.get<{ Querystring: { url?: string } }>(
    "/proxy/content",
    async (request, reply) => {
      const url = request.query.url;
      if (!url) {
        return reply.code(422).send({
          success: false,
          error: "请求参数校验失败",
        });
      }
      if (!isDomainAllowed(url)) {
        return reply.code(400).send({
          success: false,
          error: "不允许的目标域名",
        });
      }

      const sessionId = sessionIdFromRequest(request);
      if (!sessionId) {
        return reply.code(401).send({
          success: false,
          error: "未登录",
        });
      }

      try {
        const client = await manager.getOrCreate(sessionId);
        const response = await client.fetch(url, {
          followRedirects: false,
        });
        const contentType =
          response.headers["content-type"] ?? "text/plain";
        return reply
          .code(response.statusCode)
          .header("content-type", contentType)
          .send(response.body);
      } catch (error) {
        request.log.error({ err: error }, "proxy content request failed");
        return reply.code(502).send({
          success: false,
          error: "代理请求失败",
        });
      }
    },
  );

  app.get<{ Querystring: { url?: string } }>(
    "/proxy/browse",
    async (request, reply) => {
      const url = request.query.url;
      if (!url) {
        return reply.code(422).send({
          success: false,
          error: "请求参数校验失败",
        });
      }
      if (!isDomainAllowed(url)) {
        return reply.code(400).send({
          success: false,
          error: "不允许的目标域名",
        });
      }

      const sessionId = sessionIdFromRequest(request);
      if (!sessionId) {
        return reply.code(401).send({
          success: false,
          error: "未登录",
        });
      }

      try {
        const client = await manager.getOrCreate(sessionId);
        let response = await client.fetch(url, { followRedirects: false });

        // 跟随一次重定向（如 /student → /student/）。
        if (
          [301, 302, 303, 307, 308].includes(response.statusCode) &&
          response.headers.location
        ) {
          response = await client.fetch(
            new URL(response.headers.location, url).toString(),
            { followRedirects: false },
          );
        }

        const contentType = response.headers["content-type"] ?? "";
        if (
          contentType.includes("text/html") ||
          contentType.includes("text/plain")
        ) {
          const text = decodeBuffer(response.body, contentType);
          const rewritten = rewriteHtml(text, response.url, {
            attrPrefixes: {
              href: "/api/proxy/browse?url=",
              action: "/api/proxy/browse?url=",
            },
          });
          return reply
            .header("content-type", "text/html; charset=utf-8")
            .send(rewritten);
        }

        return reply
          .code(response.statusCode)
          .header("content-type", contentType)
          .send(response.body);
      } catch (error) {
        request.log.error({ err: error }, "browse proxy request failed");
        return reply.code(502).send({
          success: false,
          error: "代理浏览请求失败",
        });
      }
    },
  );

  app.get("/proxy/status", async (request, reply) => {
    const existing = sessionIdFromRequest(request);
    if (!existing) {
      const sessionId = ensureSessionId(request, reply);
      await manager.getOrCreate(sessionId);
      return { logged_in: false };
    }
    return { logged_in: await manager.isLoggedIn(existing) };
  });

  const loadFilterOptions = (
    request: FastifyRequest,
  ): Promise<FilterOptions> => filterOptionsProvider.get(request);

  app.get("/proxy/filter-options", async (request, reply) => {
    try {
      const options = await loadFilterOptions(request);
      return { success: true, data: options };
    } catch (error) {
      request.log.error({ err: error }, "get filter options failed");
      return reply.code(502).send({
        success: false,
        error: "筛选选项获取失败",
        data: hardcodedFilterOptions(),
      });
    }
  });
};
