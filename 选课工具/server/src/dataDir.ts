/**
 * 旧数据目录幂等迁移（任务 013 s1）。
 *
 * 任务 013 起运行数据统一到平台标准目录 `settings.dataDir`。升级后首次启动
 * （服务开始读写数据之前）把旧路径中的数据搬到新目录：
 *
 * - `~/.config/scu-course-tool`：`ai_master.key`、`ai_providers.json`、
 *   `ratings/`、`ratings.json`、`app.json`；
 * - `~/.cache/scu-course-tool`：`sessions/`、`plans/`、`courses/`。
 *
 * 约束：
 * - 仅当目标不存在时移动，绝不覆盖新目录中已有的数据；
 * - 同一文件系统用 `rename`（原子）；跨文件系统 `EXDEV` 时递归复制后删除源；
 * - 逐项容错：单项失败只记录日志，不影响其他条目与服务启动；
 * - 不删除旧目录中的未知文件，也不删除旧目录本身；
 * - 新旧目录相同（用户把 `SCU_DATA_DIR` 指到旧目录）时不做任何移动。
 */

import { cp, lstat, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { settings } from "./config.js";
import { errorMessage } from "./lib/errors.js";
import { ensureDir, isNodeError } from "./lib/json.js";

/** 日志接口与 `ai/providers.ts` 一致：只记录状态，不记录文件内容。 */
export interface MigrationLogger {
  info(message: string): void;
  warn(message: string): void;
}

const consoleLogger: MigrationLogger = {
  info: (message) => console.info(message),
  warn: (message) => console.warn(message),
};

/** 旧 `~/.config/scu-course-tool` 中需要迁移的条目（文件与目录）。 */
export const LEGACY_CONFIG_ITEMS: readonly string[] = Object.freeze([
  "ai_master.key",
  "ai_providers.json",
  "ratings.json",
  "app.json",
  "ratings",
]);

/** 旧 `~/.cache/scu-course-tool` 中需要迁移的条目（目录）。 */
export const LEGACY_CACHE_ITEMS: readonly string[] = Object.freeze([
  "sessions",
  "plans",
  "courses",
]);

/** 默认旧配置目录。 */
export function defaultLegacyConfigDir(): string {
  return join(homedir(), ".config", "scu-course-tool");
}

/** 默认旧缓存目录。 */
export function defaultLegacyCacheDir(): string {
  return join(homedir(), ".cache", "scu-course-tool");
}

/** 迁移使用的文件操作；测试可注入以模拟 `EXDEV` 等失败。 */
export interface LegacyMoveOps {
  rename(source: string, target: string): Promise<void>;
  copy(source: string, target: string): Promise<void>;
  remove(source: string): Promise<void>;
}

const defaultMoveOps: LegacyMoveOps = {
  rename: (source, target) => rename(source, target),
  copy: (source, target) =>
    cp(source, target, {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
    }),
  remove: (source) => rm(source, { recursive: true, force: false }),
};

export interface MigrateLegacyDataOptions {
  /** 目标统一数据目录，默认 `settings.dataDir`。 */
  dataDir?: string;
  /** 旧配置目录，默认 `~/.config/scu-course-tool`。 */
  legacyConfigDir?: string;
  /** 旧缓存目录，默认 `~/.cache/scu-course-tool`。 */
  legacyCacheDir?: string;
  logger?: MigrationLogger;
  /** 测试注入；未提供的操作使用真实文件系统。 */
  moveOps?: Partial<LegacyMoveOps>;
}

export interface MigrationFailure {
  source: string;
  target: string;
  error: string;
}

export interface MigrateLegacyDataResult {
  dataDir: string;
  /** 实际移动的条目（旧路径）。 */
  migrated: string[];
  /** 目标已存在而保留原样的条目（旧路径）。 */
  skipped: string[];
  /** 单项失败；不影响其他条目。 */
  failed: MigrationFailure[];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/**
 * 把单个条目移动到目标：优先 `rename`；遇到 `EXDEV` 时复制后删除源。
 * 目标必须不存在（调用方已检查），不使用覆盖式复制。
 */
export async function moveItemWithFallback(
  source: string,
  target: string,
  ops: LegacyMoveOps = defaultMoveOps,
): Promise<"renamed" | "copied"> {
  await ensureDir(dirname(target));
  try {
    await ops.rename(source, target);
    return "renamed";
  } catch (error) {
    if (!isNodeError(error) || error.code !== "EXDEV") {
      throw error;
    }
  }
  await ops.copy(source, target);
  await ops.remove(source);
  return "copied";
}

/**
 * 幂等迁移旧目录数据到 `settings.dataDir`。
 *
 * 返回迁移摘要；单项失败写入 `failed` 并继续，不会中断服务启动。
 */
export async function migrateLegacyData(
  options: MigrateLegacyDataOptions = {},
): Promise<MigrateLegacyDataResult> {
  const dataDir = resolve(options.dataDir ?? settings.dataDir);
  const logger = options.logger ?? consoleLogger;
  const ops: LegacyMoveOps = { ...defaultMoveOps, ...options.moveOps };

  const sources = [
    {
      dir: resolve(options.legacyConfigDir ?? defaultLegacyConfigDir()),
      items: LEGACY_CONFIG_ITEMS,
    },
    {
      dir: resolve(options.legacyCacheDir ?? defaultLegacyCacheDir()),
      items: LEGACY_CACHE_ITEMS,
    },
  ];

  const result: MigrateLegacyDataResult = {
    dataDir,
    migrated: [],
    skipped: [],
    failed: [],
  };

  await ensureDir(dataDir);

  for (const source of sources) {
    if (source.dir === dataDir) {
      // 新旧目录相同：不能把新目录当成旧目录搬移。
      logger.info(`旧数据目录与新数据目录相同，跳过迁移：${source.dir}`);
      continue;
    }
    for (const item of source.items) {
      const from = join(source.dir, item);
      const to = join(dataDir, item);
      try {
        if (!(await pathExists(from))) {
          continue;
        }
        if (await pathExists(to)) {
          result.skipped.push(from);
          logger.info(`目标已存在，跳过迁移：${from}`);
          continue;
        }
        const mode = await moveItemWithFallback(from, to, ops);
        result.migrated.push(from);
        logger.info(
          `${mode === "renamed" ? "已迁移" : "已跨盘复制并删除源"}：${from} -> ${to}`,
        );
      } catch (error) {
        const message = errorMessage(error);
        result.failed.push({ source: from, target: to, error: message });
        logger.warn(`迁移旧数据失败：${from} -> ${to}：${message}`);
      }
    }
  }

  return result;
}
