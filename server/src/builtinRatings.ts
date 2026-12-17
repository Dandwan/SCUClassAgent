/**
 * 安装包内置评价库的自动导入（任务 019）。
 *
 * 安装向导把「安装后自动导入内置评价库」的选择写入
 * `<dataDir>/builtin-ratings.json`（`{ autoImport, done }`）。应用启动时：
 * - 标记缺失 → 默认 `autoImport=true`（Linux/便携版也自动导入）；
 * - `autoImport=false` 或 `done=true` → 不导入；
 * - 已有评价数据 → 不覆盖；
 * - 导入失败只记录日志，不阻塞服务启动。
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { settings } from "./config.js";
import { errorMessage } from "./lib/errors.js";
import { readJsonFile, writeJsonFileAtomic } from "./lib/json.js";
import type { RatingsStore } from "./ratings/store.js";
import { getStore } from "./ratings/store.js";

export const BUILTIN_RATINGS_MARKER = "builtin-ratings.json";

export interface BuiltinRatingsMarker {
  autoImport?: boolean;
  done?: boolean;
}

export interface BuiltinRatingsLogger {
  warn(message: string): void;
}

export function builtinRatingsMarkerPath(dataDir = settings.dataDir): string {
  return join(dataDir, BUILTIN_RATINGS_MARKER);
}

/** 读取安装器的选择；文件缺失或损坏时返回空对象（按默认开启处理）。 */
export async function readBuiltinRatingsMarker(
  dataDir = settings.dataDir,
): Promise<BuiltinRatingsMarker> {
  try {
    const data = await readJsonFile<Record<string, unknown>>(
      builtinRatingsMarkerPath(dataDir),
    );
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      return {};
    }
    const marker: BuiltinRatingsMarker = {};
    if (typeof data.autoImport === "boolean") {
      marker.autoImport = data.autoImport;
    }
    if (typeof data.done === "boolean") {
      marker.done = data.done;
    }
    return marker;
  } catch {
    return {};
  }
}

async function writeBuiltinRatingsMarker(
  patch: BuiltinRatingsMarker,
  dataDir: string,
): Promise<void> {
  const path = builtinRatingsMarkerPath(dataDir);
  let current: Record<string, unknown> = {};
  try {
    const parsed = await readJsonFile<unknown>(path);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      current = parsed as Record<string, unknown>;
    }
  } catch {
    current = {};
  }
  await writeJsonFileAtomic(path, { ...current, ...patch });
}

export interface AutoImportBuiltinRatingsOptions {
  /** 安装包内置 zip 路径；默认读 `settings.builtinRatingsZip`。 */
  zipPath?: string | null;
  /** 数据目录（测试注入）。 */
  dataDir?: string;
  /** 评价库存储（测试注入）。 */
  store?: Pick<RatingsStore, "status" | "importZip">;
  logger?: BuiltinRatingsLogger;
}

/**
 * 按安装器选择自动导入内置评价库。
 * 返回是否真的执行了导入；任何失败都只记录日志并返回 false。
 */
export async function autoImportBuiltinRatings(
  options: AutoImportBuiltinRatingsOptions = {},
): Promise<boolean> {
  const dataDir = options.dataDir ?? settings.dataDir;
  const logger = options.logger ?? console;
  const store = options.store ?? getStore();
  try {
    const marker = await readBuiltinRatingsMarker(dataDir);
    if (marker.autoImport === false || marker.done === true) {
      return false;
    }
    const zipPath = options.zipPath ?? settings.builtinRatingsZip;
    if (!zipPath) {
      return false;
    }
    const status = await store.status();
    if (status.data_present) {
      return false;
    }
    const content = await readFile(zipPath);
    await store.importZip(content);
    await writeBuiltinRatingsMarker({ autoImport: true, done: true }, dataDir);
    return true;
  } catch (error) {
    logger.warn(`内置评价库自动导入失败：${errorMessage(error)}`);
    return false;
  }
}
