/**
 * 字符集解码：优先 UTF-8，失败时回退 GB18030。
 *
 * 教务系统部分页面仍使用 GBK/GB18030。原 Python 版依赖 httpx 的响应编码推断，
 * 这里改为显式两步：先按 content-type 的 charset 解码；未声明 charset 时先做
 * 严格 UTF-8 解码，失败后回退 GB18030。
 */

import { TextDecoder } from "node:util";

const CHARSET_PATTERN = /charset\s*=\s*"?([^";\s]+)"?/i;

function normalizeCharset(label: string): string {
  const value = label.trim().toLowerCase();
  if (
    value === "gbk" ||
    value === "gb2312" ||
    value === "gb_2312" ||
    value === "x-gbk"
  ) {
    return "gb18030";
  }
  return value;
}

/** 从 Content-Type 中提取 charset，未声明返回 null。 */
export function charsetFromContentType(
  contentType: string | null | undefined,
): string | null {
  if (!contentType) {
    return null;
  }
  const match = CHARSET_PATTERN.exec(contentType);
  return match && match[1] ? normalizeCharset(match[1]) : null;
}

function decodeWith(
  label: string,
  buffer: Uint8Array,
  fatal: boolean,
): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(buffer);
  } catch {
    return null;
  }
}

/**
 * 解码字节缓冲。指定 charset 时优先使用；未指定或解码器不可用时，
 * 先尝试严格 UTF-8，再回退 GB18030。
 */
export function decodeBuffer(
  buffer: Uint8Array,
  contentType?: string | null,
): string {
  const charset = charsetFromContentType(contentType);
  if (charset) {
    const decoded = decodeWith(charset, buffer, false);
    if (decoded !== null) {
      return decoded;
    }
  }
  const utf8 = decodeWith("utf-8", buffer, true);
  if (utf8 !== null) {
    return utf8;
  }
  const gb18030 = decodeWith("gb18030", buffer, false);
  if (gb18030 !== null) {
    return gb18030;
  }
  // 最后兜底：使用非严格 UTF-8，保证不会因解码失败抛错。
  return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
}

/** 便捷别名。 */
export function decodeText(
  buffer: Uint8Array,
  contentType?: string | null,
): string {
  return decodeBuffer(buffer, contentType);
}
