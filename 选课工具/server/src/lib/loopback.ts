/**
 * 回环地址判定（任务 013 s1）。
 *
 * 凭据、打开/清空本地数据等敏感端点只允许本机访问。判定基于 socket 地址
 * （Fastify `request.ip`），不信任 `X-Forwarded-For` 等可伪造请求头。
 */

import { AppError } from "./errors.js";

/** 允许的本机访问地址：IPv4 / IPv6 回环与 IPv4-mapped IPv6。 */
const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "::ffff:127.0.0.1",
]);

export function isLoopbackAddress(address: string | null | undefined): boolean {
  if (!address) {
    return false;
  }
  return LOOPBACK_ADDRESSES.has(address.trim());
}

/** 非回环地址抛出 403，消息可读且不暴露内部细节。 */
export function assertLoopbackAddress(
  address: string | null | undefined,
  message = "该接口仅允许本机访问",
): void {
  if (!isLoopbackAddress(address)) {
    throw new AppError(message, { statusCode: 403 });
  }
}
