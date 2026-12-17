/**
 * 独立启动入口。
 *
 * 提供可复用的 `startServer()`（Electron 主进程复用）与 CLI 启动逻辑：
 * - 监听地址与端口来自 `HOST` / `PORT`（默认 127.0.0.1:8000）；
 * - 若未显式设置 `HOST`，启动时遵循 `APP_SETTINGS_FILE` 中持久化的
 *   「允许局域网访问」开关；
 * - 启动会话清理定时器与 Cookie 预验证；
 * - 优雅关闭：停止抢课任务、清理定时器、关闭 HTTP Agent 与连接。
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { FastifyInstance } from "fastify";

import { createApp } from "./app.js";
import { autoImportBuiltinRatings } from "./builtinRatings.js";
import { settings } from "./config.js";
import { migrateLegacyData } from "./dataDir.js";
import { closeHttpAgents } from "./lib/http.js";
import { hostForLanAccess, NetworkSettingsStore } from "./networkSettings.js";
import { clientManager } from "./proxy/session.js";

const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export interface StartServerOptions {
  host?: string;
  port?: number;
  logger?: boolean;
  /** 前端构建产物目录；Electron 打包后可显式传入。 */
  staticDir?: string | null;
  /** 安装包内置评价库 zip；Electron 打包后显式传入。 */
  builtinRatingsZip?: string | null;
}

/** 未显式设置 HOST 时，按持久化的局域网开关决定监听地址。 */
export async function resolveListenHost(): Promise<string> {
  if (process.env.HOST) {
    return settings.host;
  }
  try {
    const stored = await new NetworkSettingsStore().read();
    return hostForLanAccess(stored.lanAccess);
  } catch {
    return settings.host;
  }
}

export async function startServer(
  options: StartServerOptions = {},
): Promise<FastifyInstance> {
  // 服务开始读写运行数据前，先把旧 cache/config 目录幂等迁移到统一数据目录。
  // 单项失败已在迁移内部记录；这里只兜底记录不可预期的整体失败，不阻塞启动。
  try {
    const migration = await migrateLegacyData();
    if (migration.migrated.length > 0) {
      console.log(
        `已迁移 ${migration.migrated.length} 项旧数据到 ${migration.dataDir}`,
      );
    }
    if (migration.failed.length > 0) {
      console.warn(
        `有 ${migration.failed.length} 项旧数据迁移失败，服务将继续启动`,
      );
    }
  } catch (error) {
    console.error("旧数据迁移失败，服务将继续启动：", error);
  }

  const app = await createApp({
    logger: options.logger ?? settings.debug,
    staticDir: options.staticDir,
  });
  const host = options.host ?? (await resolveListenHost());
  const port = options.port ?? settings.port;

  // 定期清理闲置教务会话与磁盘 cookie；unref 避免阻止进程退出。
  const cleanupTimer = setInterval(() => {
    void clientManager.cleanupExpired().catch((error: unknown) => {
      app.log.warn({ err: error }, "session cleanup failed");
    });
  }, SESSION_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  // hook 必须在 listen 之前注册（Fastify 不允许监听后再 addHook）。
  app.addHook("onClose", async () => {
    clearInterval(cleanupTimer);
  });

  try {
    await app.listen({ host, port });
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }

  // 按安装器选择自动导入内置评价库；异步执行，失败不阻塞服务。
  void autoImportBuiltinRatings({ zipPath: options.builtinRatingsZip })
    .then((imported) => {
      if (imported) {
        app.log.info("已自动导入内置评价库");
      }
    })
    .catch((error: unknown) => {
      app.log.warn({ err: error }, "builtin ratings auto import failed");
    });

  // 启动时尝试加载最新 Cookie 并远程验证；失败不阻塞服务。
  void clientManager
    .validateOnStartup()
    .then((ok) => {
      app.log.info(
        ok
          ? "启动检测到有效教务 Cookie，跳过登录"
          : "启动未检测到有效 Cookie，需要登录",
      );
    })
    .catch((error: unknown) => {
      app.log.warn({ err: error }, "startup cookie validation failed");
    });

  return app;
}

export async function stopServer(app: FastifyInstance): Promise<void> {
  await app.close();
  await closeHttpAgents();
}

function displayHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}

async function main(): Promise<void> {
  const app = await startServer({ logger: true });
  const address = app.server.address();
  const host =
    address && typeof address === "object"
      ? address.address
      : settings.host;
  const port =
    address && typeof address === "object" ? address.port : settings.port;
  console.log(
    `SCU 选课工具服务已启动：http://${displayHost(host)}:${port}`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`收到 ${signal}，正在关闭服务…`);
    try {
      await stopServer(app);
    } catch (error) {
      console.error("关闭服务失败：", error);
      process.exitCode = 1;
    }
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

// 避免未捕获拒绝直接终止常驻服务；详细原因仅记录日志。
process.on("unhandledRejection", (reason) => {
  console.error("未处理的 Promise 拒绝：", reason);
});

const entry = process.argv[1];
const isMainEntry =
  entry !== undefined &&
  resolve(entry) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  main().catch((error: unknown) => {
    console.error("服务启动失败：", error);
    process.exitCode = 1;
  });
}
