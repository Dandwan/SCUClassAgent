/**
 * URL 重写器。
 *
 * 对齐原 Python `proxy/rewriter.py`：把教务 HTML 中的链接、表单 action 与资源
 * 地址改写为代理路径，使所有请求保持同源。
 *
 * 两种模式：
 * - query 模式（默认）：`/api/proxy/content?url=<编码后的绝对 URL>`；
 * - path 模式（`usePath=true`）：只保留 URL 的 path + query + fragment，
 *   用于透明代理 catch-all（页面与资源都在同一源下）。
 *
 * 域名白名单与原版一致：仅 `settings.jwAllowedDomains` 内的地址会被改写。
 */

import * as cheerio from "cheerio";

import { settings } from "../config.js";
import { isAllowedDomain } from "../lib/http.js";

/** 需要改写 URL 的 HTML 属性（与 Python `_ATTRS_TO_REWRITE` 一致）。 */
const ATTRS_TO_REWRITE = ["action", "href", "src", "data-url", "data-src"];

/** CSS `url(...)`，跳过 `data:` 内联资源。 */
const CSS_URL_PATTERN = /url\(["']?(?!data:)([^"')]+)["']?\)/g;

/** 检查 URL 是否在允许的教务系统域名范围内。 */
export function isDomainAllowed(
  url: string,
  allowedDomains: readonly string[] = settings.jwAllowedDomains,
): boolean {
  return isAllowedDomain(url, allowedDomains);
}

/**
 * Python `urllib.parse.quote(value, safe="")` 的等价实现。
 * `encodeURIComponent` 不转义 `!'()*`，这里补上以保持编码一致。
 */
export function pythonQuote(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

export interface RewriteUrlOptions {
  proxyPrefix?: string;
  usePath?: boolean;
}

/** 将教务 URL 重写为代理 URL；无需改写（非白名单/data:/#）返回 null。 */
export function rewriteUrl(
  rawUrl: string,
  pageUrl: string,
  options: RewriteUrlOptions = {},
): string | null {
  if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("#")) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl, pageUrl);
  } catch {
    return null;
  }

  const absolute = parsed.toString();
  if (!isDomainAllowed(absolute)) {
    return null;
  }

  if (options.usePath) {
    let result = parsed.pathname || "/";
    if (parsed.search) {
      result += parsed.search;
    }
    if (parsed.hash) {
      result += parsed.hash;
    }
    return result;
  }

  const prefix = options.proxyPrefix ?? "/api/proxy/content?url=";
  return prefix + pythonQuote(absolute);
}

export interface RewriteHtmlOptions {
  /** 按属性覆盖代理前缀，例如 `{ href: "/api/proxy/browse?url=" }`。 */
  attrPrefixes?: Record<string, string>;
  defaultPrefix?: string;
  usePath?: boolean;
}

function rewriteCssUrls(
  css: string,
  pageUrl: string,
  usePath: boolean,
): string {
  return css.replace(CSS_URL_PATTERN, (match, inner: string) => {
    const raw = inner.trim().replace(/^["']|["']$/g, "");
    const rewritten = rewriteUrl(raw, pageUrl, { usePath });
    return rewritten ? `url("${rewritten}")` : match;
  });
}

/** 重写 HTML 文档中的所有可改写 URL。 */
export function rewriteHtml(
  html: string,
  baseUrl: string,
  options: RewriteHtmlOptions = {},
): string {
  const $ = cheerio.load(html);
  const attrPrefixes = options.attrPrefixes ?? {};
  const defaultPrefix = options.defaultPrefix ?? "/api/proxy/content?url=";
  const usePath = options.usePath ?? false;

  $("*").each((_index, element) => {
    if (!("name" in element)) {
      return;
    }
    const tagName = String(element.name).toLowerCase();
    if (!tagName) {
      return;
    }
    const $element = $(element);
    for (const attr of ATTRS_TO_REWRITE) {
      const raw = $element.attr(attr);
      if (!raw) {
        continue;
      }
      const prefix = attrPrefixes[attr] ?? defaultPrefix;
      const rewritten = rewriteUrl(raw.trim(), baseUrl, {
        proxyPrefix: prefix,
        usePath,
      });
      if (rewritten) {
        $element.attr(attr, rewritten);
      }
    }
  });

  $("style").each((_index, element) => {
    const $style = $(element);
    const css = $style.text();
    if (!css) {
      return;
    }
    const replaced = rewriteCssUrls(css, baseUrl, usePath);
    if (replaced !== css) {
      $style.text(replaced);
    }
  });

  $("*[style]").each((_index, element) => {
    const $element = $(element);
    const css = $element.attr("style") ?? "";
    if (!css.includes("url(")) {
      return;
    }
    $element.attr("style", rewriteCssUrls(css, baseUrl, usePath));
  });

  return $.html();
}
