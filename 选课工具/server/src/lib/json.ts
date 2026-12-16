/**
 * 原子 JSON 读写。
 *
 * 对齐原 Python 计划/评价/AI 配置的落盘方式：同目录临时文件写入、fsync、
 * `rename` 原子替换；默认文件权限 0600、目录 0700。JSON 使用 2 空格缩进、
 * 不转义非 ASCII 字符。
 */

import { randomUUID } from "node:crypto";
import {
  chmod,
  readFile,
  mkdir,
  open,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname } from "node:path";

export interface AtomicWriteOptions {
  /** 目标文件权限，默认 0600。 */
  mode?: number;
  /** 目录权限，默认 0700。 */
  dirMode?: number;
  /** JSON 缩进，默认 2。 */
  indent?: number;
  /** 是否追加末尾换行，默认 false（与 Python `json.dump` 一致）。 */
  trailingNewline?: boolean;
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/** 递归创建目录；仅在目录由本次调用创建时设置权限。 */
export async function ensureDir(directory: string, mode = 0o700): Promise<void> {
  const created = await mkdir(directory, { recursive: true, mode });
  if (!created) {
    return;
  }
  try {
    await chmod(directory, mode);
  } catch {
    // Windows 等平台可能不支持 chmod，忽略即可。
  }
}

/**
 * 原子写入文本文件：临时文件 + fsync + rename。
 * 写入失败时清理临时文件，不留下半成品。
 */
export async function writeFileAtomic(
  filePath: string,
  text: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const mode = options.mode ?? 0o600;
  await ensureDir(dirname(filePath), options.dirMode ?? 0o700);
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tmpPath, "w", mode);
    // open 的 mode 会受 umask 影响，显式 chmod 保证 0600。
    await handle.chmod(mode);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tmpPath, filePath);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // 忽略关闭失败，保留原始错误。
      }
    }
    try {
      await unlink(tmpPath);
    } catch {
      // 临时文件可能尚未创建或已被清理。
    }
    throw error;
  }
}

/** 原子写入 JSON。 */
export async function writeJsonFileAtomic<T>(
  filePath: string,
  value: T,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const indent = options.indent ?? 2;
  const text =
    JSON.stringify(value, null, indent) +
    (options.trailingNewline ? "\n" : "");
  await writeFileAtomic(filePath, text, options);
}

/** 读取 JSON；文件不存在返回 null，内容非法时抛出解析错误。 */
export async function readJsonFile<T>(filePath: string): Promise<T | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return JSON.parse(raw) as T;
}

/** 读取 JSON；文件不存在或内容非法时返回 fallback。 */
export async function readJsonFileOr<T>(
  filePath: string,
  fallback: T,
): Promise<T> {
  try {
    const value = await readJsonFile<T>(filePath);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

/** 删除文件；不存在时静默忽略。 */
export async function removeFileIfExists(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}
