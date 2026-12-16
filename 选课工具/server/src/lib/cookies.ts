/**
 * 最小可靠的 CookieJar。
 *
 * 对齐原 Python 版依赖 httpx/`http.cookiejar` 的核心行为：
 * - 解析 `Set-Cookie` 的 name/value/domain/path/max-age/expires/secure/httponly；
 * - 按域名与路径匹配后组装 `Cookie` 请求头；过期 cookie 自动剔除；
 * - 同名且同 domain/path 的 cookie 覆盖旧值；
 * - 提供纯 JSON 的序列化/反序列化（新会话文件格式，不兼容旧 `.pkl`）。
 *
 * 语义细节：
 * - 未携带 `Domain` 属性的 cookie 视为 host-only，只回传给同一主机；
 * - `domain` 为空字符串视为「任意主机」（兼容从旧数据手工加载的无域 cookie）；
 * - `Max-Age` 优先于 `Expires`；两者都没有时为会话 cookie（`expires=null`）；
 * - `Secure` cookie 只在 https 请求中回传。
 */

export interface CookieRecord {
  name: string;
  value: string;
  /** 规范化后的域名（小写、无前导点）；空串表示任意主机。 */
  domain: string;
  /** 是否仅匹配 `domain` 本身（无 `Domain` 属性）。 */
  hostOnly: boolean;
  path: string;
  /** 过期时间（Unix 秒）；`null` 表示会话 cookie。 */
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

const DOMAIN_PATTERN = /^[a-z0-9.-]+$/i;

function nowSeconds(nowMs: number): number {
  return Math.floor(nowMs / 1000);
}

/** RFC 6265 的默认 path：请求路径的上级目录。 */
export function defaultCookiePath(requestUrl: string): string {
  let pathname = "/";
  try {
    pathname = new URL(requestUrl).pathname || "/";
  } catch {
    return "/";
  }
  if (!pathname.startsWith("/")) {
    return "/";
  }
  const lastSlash = pathname.lastIndexOf("/");
  if (lastSlash <= 0) {
    return "/";
  }
  return pathname.slice(0, lastSlash);
}

function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^\./, "");
}

/** 解析单条 `Set-Cookie`。非法输入返回 null。 */
export function parseSetCookie(
  header: string,
  requestUrl: string,
  nowMs: number = Date.now(),
): CookieRecord | null {
  if (!header) {
    return null;
  }
  const segments = header.split(";");
  const first = segments.shift() ?? "";
  const separator = first.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = first.slice(0, separator).trim();
  const value = first.slice(separator + 1).trim();
  if (!name) {
    return null;
  }

  let domainAttribute: string | null = null;
  let pathAttribute: string | null = null;
  let maxAge: number | null = null;
  let expiresAttribute: number | null = null;
  let secure = false;
  let httpOnly = false;

  for (const segment of segments) {
    const equal = segment.indexOf("=");
    const key = (equal === -1 ? segment : segment.slice(0, equal))
      .trim()
      .toLowerCase();
    const rawValue = equal === -1 ? "" : segment.slice(equal + 1).trim();
    switch (key) {
      case "domain":
        if (rawValue) {
          domainAttribute = normalizeDomain(rawValue);
        }
        break;
      case "path":
        if (rawValue.startsWith("/")) {
          pathAttribute = rawValue;
        }
        break;
      case "max-age": {
        const parsed = Number.parseInt(rawValue, 10);
        if (Number.isFinite(parsed)) {
          maxAge = parsed;
        }
        break;
      }
      case "expires": {
        const parsed = Date.parse(rawValue);
        if (Number.isFinite(parsed)) {
          expiresAttribute = Math.floor(parsed / 1000);
        }
        break;
      }
      case "secure":
        secure = true;
        break;
      case "httponly":
        httpOnly = true;
        break;
      default:
        break;
    }
  }

  const now = nowSeconds(nowMs);
  let expires: number | null = null;
  if (maxAge !== null) {
    expires = now + maxAge;
  } else if (expiresAttribute !== null) {
    expires = expiresAttribute;
  }

  let host = "";
  try {
    host = new URL(requestUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }

  let domain: string;
  let hostOnly: boolean;
  if (domainAttribute !== null && DOMAIN_PATTERN.test(domainAttribute)) {
    domain = domainAttribute;
    hostOnly = false;
  } else {
    domain = host;
    hostOnly = true;
  }

  return {
    name,
    value,
    domain,
    hostOnly,
    path: pathAttribute ?? defaultCookiePath(requestUrl),
    expires,
    secure,
    httpOnly,
  };
}

function sameCookie(a: CookieRecord, b: CookieRecord): boolean {
  // 与 http.cookiejar 一致：以 (name, domain, path) 作为唯一键。
  return a.name === b.name && a.domain === b.domain && a.path === b.path;
}

/** 域名匹配：host-only 精确匹配；域 cookie 允许子域。 */
export function cookieDomainMatches(
  host: string,
  cookie: Pick<CookieRecord, "domain" | "hostOnly">,
): boolean {
  const normalizedHost = host.toLowerCase();
  if (!cookie.domain) {
    return true;
  }
  if (cookie.hostOnly) {
    return normalizedHost === cookie.domain;
  }
  return (
    normalizedHost === cookie.domain ||
    normalizedHost.endsWith(`.${cookie.domain}`)
  );
}

/** 路径匹配：完全相等，或请求路径以 cookie path 开头且边界为 `/`。 */
export function cookiePathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) {
    return true;
  }
  if (!requestPath.startsWith(cookiePath)) {
    return false;
  }
  if (cookiePath.endsWith("/")) {
    return true;
  }
  return requestPath.charAt(cookiePath.length) === "/";
}

export class CookieJar {
  private readonly records: CookieRecord[] = [];

  get size(): number {
    return this.records.length;
  }

  /** 当前所有 cookie 的浅拷贝。 */
  toJSON(): CookieRecord[] {
    return this.records.map((cookie) => ({ ...cookie }));
  }

  /** 从 JSON 反序列化；非法条目被丢弃，不抛异常。 */
  static fromJSON(value: unknown): CookieJar {
    const jar = new CookieJar();
    if (!Array.isArray(value)) {
      return jar;
    }
    for (const entry of value) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const raw = entry as Record<string, unknown>;
      const name = typeof raw.name === "string" ? raw.name : "";
      if (!name) {
        continue;
      }
      const domain = normalizeDomain(
        typeof raw.domain === "string" ? raw.domain : "",
      );
      const path =
        typeof raw.path === "string" && raw.path.startsWith("/")
          ? raw.path
          : "/";
      const expires =
        typeof raw.expires === "number" && Number.isFinite(raw.expires)
          ? raw.expires
          : null;
      jar.records.push({
        name,
        value: typeof raw.value === "string" ? raw.value : String(raw.value ?? ""),
        domain,
        hostOnly:
          typeof raw.hostOnly === "boolean" ? raw.hostOnly : domain === "",
        path,
        expires,
        secure: raw.secure === true,
        httpOnly: raw.httpOnly === true || raw.httponly === true,
      });
    }
    jar.removeExpired();
    return jar;
  }

  /** 直接追加已解析的 cookie 记录（同名同域同路径覆盖旧值）。 */
  addRecords(records: readonly CookieRecord[]): void {
    for (const record of records) {
      const normalized: CookieRecord = {
        ...record,
        domain: normalizeDomain(record.domain),
        path:
          typeof record.path === "string" && record.path.startsWith("/")
            ? record.path
            : "/",
      };
      this.removeMatching(normalized);
      this.records.push(normalized);
    }
  }

  /** 解析并写入一条 `Set-Cookie`；过期 cookie 会删除同键旧值。 */
  setCookie(header: string, requestUrl: string, nowMs: number = Date.now()): void {
    const parsed = parseSetCookie(header, requestUrl, nowMs);
    if (!parsed) {
      return;
    }
    this.removeMatching(parsed);
    if (parsed.expires !== null && parsed.expires <= nowSeconds(nowMs)) {
      return;
    }
    this.records.push(parsed);
  }

  /** 批量解析 `Set-Cookie` 头。 */
  setCookieHeaders(
    headers: readonly string[] | undefined,
    requestUrl: string,
    nowMs: number = Date.now(),
  ): void {
    if (!headers) {
      return;
    }
    for (const header of headers) {
      this.setCookie(header, requestUrl, nowMs);
    }
  }

  /** 移除所有已过期 cookie。 */
  removeExpired(nowMs: number = Date.now()): void {
    const now = nowSeconds(nowMs);
    for (let index = this.records.length - 1; index >= 0; index -= 1) {
      const cookie = this.records[index]!;
      if (cookie.expires !== null && cookie.expires <= now) {
        this.records.splice(index, 1);
      }
    }
  }

  /** 组装发送给目标 URL 的 `Cookie` 头；无匹配返回空串。 */
  getCookieHeader(target: string, nowMs: number = Date.now()): string {
    this.removeExpired(nowMs);
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return "";
    }
    const host = url.hostname.toLowerCase();
    const path = url.pathname || "/";
    const isSecure = url.protocol === "https:";
    const matched = this.records.filter(
      (cookie) =>
        cookieDomainMatches(host, cookie) &&
        cookiePathMatches(path, cookie.path) &&
        (!cookie.secure || isSecure),
    );
    return matched.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  }

  /** 是否包含指定名称的 cookie（不判断域名/路径）。 */
  has(name: string): boolean {
    return this.records.some((cookie) => cookie.name === name);
  }

  /** 所有 cookie 名称集合。 */
  names(): Set<string> {
    return new Set(this.records.map((cookie) => cookie.name));
  }

  clear(): void {
    this.records.length = 0;
  }

  private removeMatching(target: CookieRecord): void {
    for (let index = this.records.length - 1; index >= 0; index -= 1) {
      if (sameCookie(this.records[index]!, target)) {
        this.records.splice(index, 1);
      }
    }
  }
}
