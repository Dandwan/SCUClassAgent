/**
 * 哈希帮助函数：sha256 / md5。
 *
 * 对应 Python 中的 `hashlib.sha256(...).hexdigest()` 与 `hashlib.md5(...)`；
 * 输入按 UTF-8 编码，支持字符串与字节缓冲。
 */

import { createHash } from "node:crypto";

export type HashInput = string | Buffer | Uint8Array | ArrayBuffer;

function toBytes(input: HashInput): Buffer {
  if (typeof input === "string") {
    return Buffer.from(input, "utf8");
  }
  if (Buffer.isBuffer(input)) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return Buffer.from(new Uint8Array(input));
  }
  return Buffer.from(input);
}

export function sha256Hex(input: HashInput): string {
  return createHash("sha256").update(toBytes(input)).digest("hex");
}

export function md5Hex(input: HashInput): string {
  return createHash("md5").update(toBytes(input)).digest("hex");
}

/** 客户端隔离文件名：`sha256(client_id)[:32]`。 */
export function clientHash(clientId: string, length = 32): string {
  return sha256Hex(clientId).slice(0, length);
}
