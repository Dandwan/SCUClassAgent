/**
 * 代理组合入口。
 *
 * - 重新导出 rewriter / forwarder 的公共函数（对齐 Python `proxy/handler.py` 门面）；
 * - 提供透明代理 catch-all 的可复用转发函数 `forwardTransparent`。
 *   路由注册放到 s10（应用装配阶段），本阶段只保证函数可直接复用。
 */

import { settings } from "../config.js";
import { AppError } from "../lib/errors.js";
import { decodeBuffer } from "../lib/text.js";
import { isDomainAllowed, rewriteHtml } from "./rewriter.js";
import type { JwSessionClient } from "./session.js";

export { isDomainAllowed, rewriteUrl, rewriteHtml } from "./rewriter.js";
export {
  TooManyRedirects,
  fetchAndRewrite,
  forwardRequest,
  detectLoginSuccess,
} from "./forwarder.js";

export interface TransparentProxyRequest {
  /** 以 `/` 开头的教务路径，例如 `/student/courseSelect/index`。 */
  path: string;
  /** 原始查询串（不含 `?`）。 */
  query?: string;
  method?: string;
  body?: Buffer | Uint8Array;
  contentType?: string;
}

export interface TransparentProxyResult {
  statusCode: number;
  contentType: string;
  /** HTML 为已重写的字符串；其余资源保持原始字节。 */
  body: string | Buffer;
}

/**
 * 透明代理转发：把非 `/api` 请求转发到教务系统。
 *
 * - 仅允许白名单域名（SSRF 防护）；
 * - 自动跟随重定向（与旧版 `follow_redirects=True` 一致）；
 * - HTML 以 path 模式重写 URL，使页面与资源保持同源；
 * - 非 HTML 原样透传。
 */
export async function forwardTransparent(
  client: JwSessionClient,
  request: TransparentProxyRequest,
): Promise<TransparentProxyResult> {
  const path = request.path.startsWith("/") ? request.path : `/${request.path}`;
  let target = `${settings.jwBaseUrl}${path}`;
  if (request.query) {
    target += `?${request.query}`;
  }

  if (!isDomainAllowed(target)) {
    throw new AppError("不允许的目标域名", { statusCode: 400 });
  }

  const headers: Record<string, string> = {};
  if (request.contentType) {
    headers["Content-Type"] = request.contentType;
  }

  try {
    const response = await client.fetch(target, {
      method: request.method ?? "GET",
      headers,
      body: request.body,
      followRedirects: true,
    });

    const contentType = response.headers["content-type"] ?? "";
    if (contentType.includes("text/html")) {
      const text = decodeBuffer(response.body, contentType);
      const html = rewriteHtml(text, response.url, {
        defaultPrefix: "/",
        usePath: true,
      });
      return {
        statusCode: response.statusCode,
        contentType: contentType || "text/html; charset=utf-8",
        body: html,
      };
    }

    return {
      statusCode: response.statusCode,
      contentType: contentType || "application/octet-stream",
      body: response.body,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("代理请求失败", { statusCode: 502, cause: error });
  }
}
