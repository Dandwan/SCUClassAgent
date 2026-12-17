/**
 * Electron 主进程（任务 012 s10）。
 *
 * - 单实例锁；
 * - 内嵌启动 TypeScript 服务（复用 `server` 的 `startServer`），默认
 *   127.0.0.1:8000，端口占用时顺序尝试后续端口；
 * - 系统托盘常驻，右键菜单「打开 WebUI」「退出」；不创建 BrowserWindow；
 * - 「打开 WebUI」用系统默认浏览器打开本机地址（仅允许本机 http URL）；
 * - 「退出」先关闭服务、销毁托盘，再退出；
 * - macOS 隐藏 Dock；不实现开机自启与自动更新。
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";

import {
  app,
  dialog,
  Menu,
  nativeImage,
  shell,
  Tray,
} from "electron";

interface ServerStartOptions {
  port?: number;
  staticDir?: string | null;
  logger?: boolean;
  builtinRatingsZip?: string | null;
}

interface ServerInstance {
  server: {
    address(): AddressInfo | string | null;
  };
}

interface ServerModule {
  startServer(options?: ServerStartOptions): Promise<ServerInstance>;
  stopServer(instance: ServerInstance): Promise<void>;
}

const DEFAULT_PORT = 8000;
const PORT_ATTEMPTS = 10;

let serverApp: ServerInstance | null = null;
let serverModule: ServerModule | null = null;
let tray: Tray | null = null;
let baseUrl = "";
let shuttingDown = false;

function isAddressInUse(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
  );
}

function actualPort(instance: ServerInstance): number {
  const address = instance.server.address();
  if (address && typeof address === "object") {
    return address.port;
  }
  return DEFAULT_PORT;
}

/** 开发态读取 `../server/dist`，打包后读取随包复制的 `build/server`。 */
function resolveRuntimePaths(): { entry: string; staticDir: string } {
  const appRoot = app.getAppPath();
  if (app.isPackaged) {
    return {
      entry: join(appRoot, "build", "server", "index.js"),
      staticDir: join(appRoot, "build", "frontend"),
    };
  }
  return {
    entry: join(appRoot, "..", "server", "dist", "index.js"),
    staticDir: join(appRoot, "..", "frontend", "dist"),
  };
}

/** 安装包内置评价库：随 prepare 复制到 `build/ratings/builtin-ratings.zip`。 */
function resolveBuiltinRatingsZip(): string | null {
  const candidate = join(
    app.getAppPath(),
    "build",
    "ratings",
    "builtin-ratings.zip",
  );
  return existsSync(candidate) ? candidate : null;
}

async function loadServerModule(): Promise<ServerModule> {
  if (serverModule) {
    return serverModule;
  }
  const { entry } = resolveRuntimePaths();
  const imported = (await import(pathToFileURL(entry).href)) as unknown as
    ServerModule;
  serverModule = imported;
  return imported;
}

/** 启动服务，端口占用时顺序尝试后续端口。 */
async function bootServer(): Promise<{ instance: ServerInstance; port: number }> {
  const module = await loadServerModule();
  const { staticDir } = resolveRuntimePaths();
  let lastError: unknown = null;

  for (let offset = 0; offset < PORT_ATTEMPTS; offset += 1) {
    const port = DEFAULT_PORT + offset;
    try {
      const instance = await module.startServer({
        port,
        staticDir,
        logger: false,
        builtinRatingsZip: resolveBuiltinRatingsZip(),
      });
      return { instance, port: actualPort(instance) };
    } catch (error) {
      lastError = error;
      if (!isAddressInUse(error)) {
        break;
      }
    }
  }

  throw lastError ?? new Error("无法启动本地服务");
}

/** 仅允许本机 http(s) 地址，避免托盘把任意 URL 交给默认浏览器。 */
export function isLocalHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    return (
      url.hostname === "127.0.0.1" ||
      url.hostname === "localhost" ||
      url.hostname === "::1"
    );
  } catch {
    return false;
  }
}

async function openWebUi(): Promise<void> {
  if (!baseUrl || !isLocalHttpUrl(baseUrl)) {
    return;
  }
  await shell.openExternal(baseUrl);
}

function buildTray(port: number): Tray {
  const iconPath = join(app.getAppPath(), "assets", "tray.png");
  const image = nativeImage.createFromPath(iconPath);
  if (process.platform === "darwin") {
    image.setTemplateImage(true);
  }
  const nextTray = new Tray(image);
  nextTray.setToolTip(`SCU 选课工具 · http://127.0.0.1:${port}`);
  const menu = Menu.buildFromTemplate([
    {
      label: "打开 WebUI",
      click: () => {
        void openWebUi().catch((error: unknown) => {
          console.error("打开浏览器失败：", error);
        });
      },
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        void shutdown(0);
      },
    },
  ]);
  nextTray.setContextMenu(menu);
  return nextTray;
}

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  try {
    if (serverApp && serverModule) {
      await serverModule.stopServer(serverApp);
    }
  } catch (error) {
    console.error("关闭内嵌服务失败：", error);
  } finally {
    serverApp = null;
    if (tray) {
      tray.destroy();
      tray = null;
    }
    app.exit(code);
  }
}

async function bootstrap(): Promise<void> {
  if (process.platform === "darwin") {
    app.dock?.hide();
  }

  const { instance, port } = await bootServer();
  serverApp = instance;
  baseUrl = `http://127.0.0.1:${port}`;
  tray = buildTray(port);
  console.log(`SCU 选课工具桌面壳已启动：${baseUrl}`);

  // 启动成功后默认用系统浏览器打开 WebUI；失败只记录日志，不影响托盘与服务。
  try {
    await openWebUi();
  } catch (error) {
    console.error("自动打开 WebUI 失败：", error);
  }
}

function handleStartupError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error("桌面壳启动失败：", error);
  dialog.showErrorBox(
    "SCU 选课工具启动失败",
    `${message}\n\n请确认已执行 npm run build 生成 server/frontend 产物。`,
  );
  void shutdown(1);
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    // 不创建窗口；在首实例内用系统浏览器再次打开 WebUI。
    void openWebUi().catch((error: unknown) => {
      console.error("打开 WebUI 失败：", error);
    });
  });

  app.on("window-all-closed", () => {
    // 托盘常驻：没有窗口也不退出。
  });

  app.on("activate", () => {
    // 无窗口应用，忽略 Dock/任务栏激活。
  });

  process.once("SIGINT", () => void shutdown(0));
  process.once("SIGTERM", () => void shutdown(0));

  app.whenReady().then(bootstrap).catch(handleStartupError);
}
