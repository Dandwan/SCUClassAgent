/**
 * 本地数据管理路由（任务 013 s1）。
 *
 * - `GET /settings/storage` → `{ success, data: { dataDir } }`；
 * - `POST /settings/storage/open` → 调用平台文件管理器打开数据目录；
 * - `POST /settings/storage/clear` → 删除数据目录下全部条目并保留目录本身。
 *
 * `open` / `clear` 只允许回环地址访问。清空操作逐个删除 `dataDir` 的直接子项，
 * 符号链接只删除链接本身，绝不跟随到目录外；失败返回可读中文错误。
 */

import { spawn } from "node:child_process";
import { readdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";

import type {
  FastifyPluginAsync,
  FastifyRequest,
} from "fastify";

import { settings } from "../config.js";
import { AppError, isAppError, errorMessage } from "../lib/errors.js";
import { ensureDir, isNodeError } from "../lib/json.js";
import { assertLoopbackAddress } from "../lib/loopback.js";

/** 最小子进程接口，便于测试注入。 */
export interface SpawnedProcess {
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "spawn", listener: () => void): unknown;
  unref(): void;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { detached: boolean; stdio: "ignore" },
) => SpawnedProcess;

const defaultSpawn: SpawnFn = (command, args, options) =>
  spawn(command, [...args], options) as unknown as SpawnedProcess;

export interface StorageRoutesOptions {
  /** 默认 `settings.dataDir`；测试可传临时目录。 */
  dataDir?: string;
  /** 测试可注入 spawn 桩。 */
  spawn?: SpawnFn;
  /** 平台判定，默认 `process.platform`。 */
  platform?: NodeJS.Platform;
}

function ok<T>(data: T): { success: true; data: T } {
  return { success: true, data };
}

/** 平台文件管理器命令。 */
export function dataDirOpenCommand(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return "explorer";
  }
  if (platform === "darwin") {
    return "open";
  }
  return "xdg-open";
}

/** 启动文件管理器并等待 spawn 成功/失败；成功后 unref，不阻塞服务。 */
async function launchOpener(
  command: string,
  target: string,
  spawnFn: SpawnFn,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let child: SpawnedProcess;
    try {
      child = spawnFn(command, [target], {
        detached: true,
        stdio: "ignore",
      });
    } catch (error) {
      rejectPromise(error);
      return;
    }

    let settled = false;
    child.once("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      rejectPromise(error);
    });
    child.once("spawn", () => {
      if (settled) {
        return;
      }
      settled = true;
      child.unref();
      resolvePromise();
    });
  });
}

async function removeEntry(path: string, isDirectory: boolean): Promise<void> {
  if (isDirectory) {
    await rm(path, { recursive: true, force: true });
    return;
  }
  await rm(path, { force: true });
}

/** 清空目录内容但保留目录本身；符号链接只删除链接。 */
async function clearDirectory(target: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      await ensureDir(target);
      return;
    }
    throw error;
  }

  for (const entry of entries) {
    const path = join(target, entry.name);
    if (entry.isSymbolicLink()) {
      await unlink(path);
      continue;
    }
    await removeEntry(path, entry.isDirectory());
  }
  await ensureDir(target);
}

export const storageRoutes: FastifyPluginAsync<StorageRoutesOptions> = async (
  app,
  options,
) => {
  const dataDir = options.dataDir ?? settings.dataDir;
  const spawnFn = options.spawn ?? defaultSpawn;
  const platform = options.platform ?? process.platform;

  const loopbackOnly = async (request: FastifyRequest): Promise<void> => {
    assertLoopbackAddress(request.ip);
  };

  app.get("/settings/storage", async () => ok({ dataDir }));

  app.post(
    "/settings/storage/open",
    { preHandler: loopbackOnly },
    async () => {
      try {
        await ensureDir(dataDir);
        await launchOpener(
          dataDirOpenCommand(platform),
          dataDir,
          spawnFn,
        );
      } catch (error) {
        if (isAppError(error)) {
          throw error;
        }
        const message =
          isNodeError(error) && error.code === "ENOENT"
            ? `无法打开本地数据目录：未找到系统命令 ${dataDirOpenCommand(platform)}`
            : `无法打开本地数据目录：${errorMessage(error)}`;
        throw new AppError(message, { statusCode: 500, expose: true, cause: error });
      }
      return ok({ opened: true });
    },
  );

  app.post(
    "/settings/storage/clear",
    { preHandler: loopbackOnly },
    async () => {
      try {
        await clearDirectory(dataDir);
      } catch (error) {
        if (isAppError(error)) {
          throw error;
        }
        throw new AppError(
          `清空本地数据失败：${errorMessage(error)}`,
          { statusCode: 500, expose: true, cause: error },
        );
      }
      return ok({ cleared: true, restartRequired: true });
    },
  );
};
