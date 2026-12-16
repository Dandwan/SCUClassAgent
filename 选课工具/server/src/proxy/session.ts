/**
 * 教务会话管理。
 *
 * 按 `session_id` 管理带 CookieJar 的教务 HTTP 客户端，对齐原 Python
 * `proxy/session.py` 的核心行为：
 * - 每个浏览器会话对应一个共享的教务客户端（undici，手动重定向，仅教务域名放宽 TLS）；
 * - Cookie 同时保存在内存与磁盘，磁盘格式改为 JSON：`<sha256(session_id)[:32]>.json`
 *   （文件 0600、目录 0700）；
 * - 旧 `.pkl` 登录态**忽略且不删除**；
 * - 启动时加载最新 JSON cookie 并远程校验；`logged_in` 判定、闲置会话清理、
 *   登录前清理旧 cookie、销毁会话删除 cookie 文件的行为保持不变。
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { readdir, stat } from "node:fs/promises";

import { settings, type Settings } from "../config.js";
import { CookieJar } from "../lib/cookies.js";
import { AppError } from "../lib/errors.js";
import { clientHash } from "../lib/hash.js";
import {
  httpRequest,
  type HttpRequestOptions,
  type HttpResponse,
} from "../lib/http.js";
import {
  isNodeError,
  readJsonFile,
  removeFileIfExists,
  writeJsonFileAtomic,
} from "../lib/json.js";
import { KeyedMutex } from "../lib/lock.js";

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const DEFAULT_COOKIE_DIR = join(
  homedir(),
  ".cache",
  "scu-course-tool",
  "sessions",
);

/** 可注入的请求实现，测试中替换为 mock，避免访问真实教务。 */
export type SessionRequestFn = (
  url: string,
  options: HttpRequestOptions,
) => Promise<HttpResponse>;

export interface JwSessionClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  allowedDomains?: readonly string[];
  requestFn?: SessionRequestFn;
}

export interface JwFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  followRedirects?: boolean;
  maxRedirects?: number;
  signal?: AbortSignal;
}

/**
 * 单个教务会话的 HTTP 客户端。
 *
 * 每次请求自动带上 jar 中匹配的 Cookie，并把响应中的 `Set-Cookie` 写回 jar；
 * 重定向逐跳处理，确保中间响应（如 SSO 跳转）的 Cookie 也能被捕获。
 */
export class JwSessionClient {
  readonly jar = new CookieJar();
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;
  private readonly allowedDomains: readonly string[];
  private readonly requestFn: SessionRequestFn;

  constructor(options: JwSessionClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? settings.jwBaseUrl;
    this.timeoutMs = options.timeoutMs ?? settings.proxyTimeout * 1000;
    this.maxRedirects = options.maxRedirects ?? settings.maxRedirects;
    this.requestFn = options.requestFn ?? httpRequest;

    const baseHost = (() => {
      try {
        return new URL(this.baseUrl).hostname.toLowerCase();
      } catch {
        return "";
      }
    })();
    const configured = options.allowedDomains ?? settings.jwAllowedDomains;
    this.allowedDomains =
      baseHost && !configured.includes(baseHost)
        ? [...configured, baseHost]
        : configured;
  }

  /** 把相对路径解析为教务基地址下的绝对 URL。 */
  resolveUrl(target: string): string {
    try {
      return new URL(target).toString();
    } catch {
      return new URL(target, this.baseUrl).toString();
    }
  }

  /**
   * 发起请求，逐跳处理重定向并维护 CookieJar。
   * 默认不跟随重定向（与原 httpx 客户端默认 `follow_redirects=False` 一致）。
   */
  async fetch(
    target: string,
    options: JwFetchOptions = {},
  ): Promise<HttpResponse> {
    let url = this.resolveUrl(target);
    let method = (options.method ?? "GET").toUpperCase();
    let body = options.body;
    const followRedirects = options.followRedirects ?? false;
    const maxRedirects = options.maxRedirects ?? this.maxRedirects;

    for (let redirects = 0; ; redirects += 1) {
      const headers: Record<string, string> = { ...options.headers };
      const cookieHeader = this.jar.getCookieHeader(url);
      if (cookieHeader) {
        headers.cookie = headers.cookie
          ? `${headers.cookie}; ${cookieHeader}`
          : cookieHeader;
      }

      const response = await this.requestFn(url, {
        method,
        headers,
        body,
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        followRedirects: false,
        maxRedirects,
        allowedDomains: this.allowedDomains,
        signal: options.signal,
      });
      this.jar.setCookieHeaders(response.setCookie, url);

      if (
        followRedirects &&
        REDIRECT_STATUS.has(response.statusCode) &&
        response.headers.location
      ) {
        if (redirects >= maxRedirects) {
          throw new AppError("上游重定向次数过多", { statusCode: 502 });
        }
        if (
          response.statusCode === 303 ||
          ((response.statusCode === 301 || response.statusCode === 302) &&
            method === "POST")
        ) {
          method = "GET";
          body = undefined;
        }
        url = new URL(response.headers.location, url).toString();
        continue;
      }

      return { ...response, url };
    }
  }

  get(target: string, options: JwFetchOptions = {}): Promise<HttpResponse> {
    return this.fetch(target, { ...options, method: "GET" });
  }
}

export interface JwSessionManagerOptions {
  cookieDir?: string;
  config?: Settings;
  requestFn?: SessionRequestFn;
  /** 可注入的时钟，返回毫秒时间戳；测试用于模拟闲置超时。 */
  now?: () => number;
  baseUrl?: string;
}

interface SessionEntry {
  client: JwSessionClient;
  loggedIn: boolean;
  lastAccess: number;
}

/** Cookie 目录中的 JSON 文件名：`<sha256(session_id)[:32]>.json`。 */
export function sessionCookieFileName(sessionId: string): string {
  return `${clientHash(sessionId, 32)}.json`;
}

export class JwSessionManager {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly mutex = new KeyedMutex();
  private readonly cookieDir: string;
  private readonly config: Settings;
  private readonly requestFn: SessionRequestFn | undefined;
  private readonly now: () => number;
  private readonly baseUrl: string;

  private startupValidated = false;
  private startupCookiePath: string | null = null;

  constructor(options: JwSessionManagerOptions = {}) {
    this.cookieDir = options.cookieDir ?? DEFAULT_COOKIE_DIR;
    this.config = options.config ?? settings;
    this.requestFn = options.requestFn;
    this.now = options.now ?? Date.now;
    this.baseUrl = options.baseUrl ?? this.config.jwBaseUrl;
  }

  /** 会话 cookie 文件路径。 */
  cookiePath(sessionId: string): string {
    return join(this.cookieDir, sessionCookieFileName(sessionId));
  }

  private newClient(): JwSessionClient {
    return new JwSessionClient({
      baseUrl: this.baseUrl,
      timeoutMs: this.config.proxyTimeout * 1000,
      maxRedirects: this.config.maxRedirects,
      requestFn: this.requestFn,
    });
  }

  /** 列出目录中的 JSON cookie 文件，旧 `.pkl` 一律忽略。 */
  private async listCookieFiles(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.cookieDir);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
    return entries
      .filter((name) => name.endsWith(".json"))
      .map((name) => join(this.cookieDir, name));
  }

  /** 返回修改时间最新的 JSON cookie 文件。 */
  async findLatestCookieFile(): Promise<string | null> {
    const files = await this.listCookieFiles();
    let latest: { path: string; mtimeMs: number } | null = null;
    for (const file of files) {
      try {
        const info = await stat(file);
        if (!latest || info.mtimeMs > latest.mtimeMs) {
          latest = { path: file, mtimeMs: info.mtimeMs };
        }
      } catch {
        // 文件可能已被并发清理，跳过。
      }
    }
    return latest ? latest.path : null;
  }

  private async loadJarFromPath(
    path: string,
    jar: CookieJar,
    deleteOnError: boolean,
  ): Promise<boolean> {
    try {
      const data = await readJsonFile<unknown>(path);
      if (data === null) {
        return false;
      }
      const loaded = CookieJar.fromJSON(data);
      jar.addRecords(loaded.toJSON());
      return true;
    } catch {
      if (deleteOnError) {
        await removeFileIfExists(path).catch(() => undefined);
      }
      return false;
    }
  }

  private async loadSessionCookies(
    sessionId: string,
    jar: CookieJar,
  ): Promise<boolean> {
    const path = this.cookiePath(sessionId);
    let exists = true;
    try {
      await stat(path);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        exists = false;
      }
    }
    if (!exists) {
      return false;
    }
    return this.loadJarFromPath(path, jar, true);
  }

  private async saveJar(sessionId: string, jar: CookieJar): Promise<void> {
    if (jar.size === 0) {
      return;
    }
    await writeJsonFileAtomic(this.cookiePath(sessionId), jar.toJSON(), {
      mode: 0o600,
      dirMode: 0o700,
    });
  }

  private hasValidCookies(jar: CookieJar): boolean {
    const names = jar.names();
    return names.has("JSESSIONID") || names.has("student.urpSoft.cn");
  }

  /** 启动时：加载最新 JSON cookie 并远程请求课表接口验证。 */
  async validateOnStartup(): Promise<boolean> {
    return this.mutex.run("session-manager", async () => {
      const latest = await this.findLatestCookieFile();
      if (!latest) {
        this.startupValidated = false;
        return false;
      }

      const temp = this.newClient();
      const loaded = await this.loadJarFromPath(latest, temp.jar, false);
      if (!loaded) {
        this.startupValidated = false;
        return false;
      }

      let valid = false;
      try {
        const url = new URL(
          "/student/courseSelect/thisSemesterCurriculum/callback",
          this.baseUrl,
        );
        url.searchParams.set("planCode", this.config.planCode);
        url.searchParams.set("semesterId", "");
        const response = await temp.fetch(url.toString(), {
          followRedirects: false,
          timeoutMs: 10_000,
        });
        valid = response.statusCode === 200;
      } catch {
        valid = false;
      }

      this.startupValidated = valid;
      this.startupCookiePath = valid ? latest : null;
      return valid;
    });
  }

  /** 登录前清理：删除所有旧 JSON cookie 文件（不触碰 `.pkl`）。 */
  async deleteAllCookies(): Promise<void> {
    await this.mutex.run("session-manager", async () => {
      const files = await this.listCookieFiles();
      await Promise.all(
        files.map((file) => removeFileIfExists(file).catch(() => undefined)),
      );
    });
  }

  /** 获取或创建会话客户端。 */
  async getOrCreate(sessionId: string): Promise<JwSessionClient> {
    return this.mutex.run("session-manager", async () => {
      const now = this.now();
      const existing = this.sessions.get(sessionId);
      if (existing) {
        existing.lastAccess = now;
        // 后端重启后 logged_in 可能为 false，但磁盘 cookie 仍有效。
        if (!existing.loggedIn && this.hasValidCookies(existing.client.jar)) {
          existing.loggedIn = true;
        }
        return existing.client;
      }

      await this.cleanupLocked(now);

      const client = this.newClient();
      await this.loadSessionCookies(sessionId, client.jar);
      let hasCookies = this.hasValidCookies(client.jar);

      // 会话专属 cookie 不存在时，回退到启动时验证通过的共享 cookie。
      if (!hasCookies && this.startupValidated) {
        let path = this.startupCookiePath;
        if (!path) {
          path = await this.findLatestCookieFile();
          this.startupCookiePath = path;
        }
        if (path) {
          await this.loadJarFromPath(path, client.jar, false);
          hasCookies = this.hasValidCookies(client.jar);
        }
      }

      const loggedIn = this.startupValidated && hasCookies;
      this.sessions.set(sessionId, {
        client,
        loggedIn,
        lastAccess: now,
      });
      return client;
    });
  }

  /** 将内存 jar 持久化到磁盘。 */
  async saveCookies(sessionId: string): Promise<void> {
    await this.mutex.run("session-manager", async () => {
      const entry = this.sessions.get(sessionId);
      if (!entry) {
        return;
      }
      await this.saveJar(sessionId, entry.client.jar);
    });
  }

  async setLoggedIn(sessionId: string, loggedIn = true): Promise<void> {
    await this.mutex.run("session-manager", async () => {
      const entry = this.sessions.get(sessionId);
      if (entry) {
        entry.loggedIn = loggedIn;
      }
    });
  }

  async isLoggedIn(sessionId: string): Promise<boolean> {
    return this.mutex.run("session-manager", async () => {
      return this.sessions.get(sessionId)?.loggedIn ?? false;
    });
  }

  /** 获取已存在的客户端（不创建新会话）。 */
  async getClient(sessionId: string): Promise<JwSessionClient | null> {
    return this.mutex.run("session-manager", async () => {
      const entry = this.sessions.get(sessionId);
      if (!entry) {
        return null;
      }
      entry.lastAccess = this.now();
      return entry.client;
    });
  }

  /** 销毁会话并删除 cookie 文件。 */
  async destroy(sessionId: string): Promise<void> {
    await this.mutex.run("session-manager", async () => {
      const entry = this.sessions.get(sessionId);
      this.sessions.delete(sessionId);
      if (entry) {
        await removeFileIfExists(this.cookiePath(sessionId)).catch(
          () => undefined,
        );
      }
    });
  }

  /** 异步清理闲置超时会话（含磁盘文件）。 */
  async cleanupExpired(): Promise<void> {
    await this.mutex.run("session-manager", async () => {
      await this.cleanupLocked(this.now());
    });
  }

  private async cleanupLocked(now: number): Promise<void> {
    const idleThreshold =
      now - this.config.sessionIdleMinutes * 60 * 1000;
    const expired: string[] = [];
    for (const [sessionId, entry] of this.sessions) {
      if (entry.lastAccess < idleThreshold) {
        expired.push(sessionId);
      }
    }
    for (const sessionId of expired) {
      this.sessions.delete(sessionId);
      await removeFileIfExists(this.cookiePath(sessionId)).catch(
        () => undefined,
      );
    }
  }

  /** 当前内存中的会话数量（测试与诊断用）。 */
  get sessionCount(): number {
    return this.sessions.size;
  }

  /** 是否已通过启动 cookie 验证（测试与诊断用）。 */
  get startupCookieValidated(): boolean {
    return this.startupValidated;
  }
}

/** 全局单例（路由与后续爬虫共用）。 */
export const clientManager = new JwSessionManager();

// ── 便捷函数（对齐 Python 版导出） ─────────────────────────────

export function getJwSession(sessionId: string): Promise<JwSessionClient> {
  return clientManager.getOrCreate(sessionId);
}

export function saveCookies(sessionId: string): Promise<void> {
  return clientManager.saveCookies(sessionId);
}

export function isLoggedIn(sessionId: string): Promise<boolean> {
  return clientManager.isLoggedIn(sessionId);
}

export function setLoggedIn(
  sessionId: string,
  loggedIn = true,
): Promise<void> {
  return clientManager.setLoggedIn(sessionId, loggedIn);
}

export function getClient(
  sessionId: string,
): Promise<JwSessionClient | null> {
  return clientManager.getClient(sessionId);
}

export function deleteAllCookies(): Promise<void> {
  return clientManager.deleteAllCookies();
}

export function validateOnStartup(): Promise<boolean> {
  return clientManager.validateOnStartup();
}
