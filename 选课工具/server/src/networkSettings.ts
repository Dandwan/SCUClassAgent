/**
 * 应用级网络设置（局域网访问开关）。
 *
 * 持久化到 `APP_SETTINGS_FILE`（默认 `~/.config/scu-course-tool/app.json`），
 * 结构为 `{ "lanAccess": boolean }`，默认关闭。切换时需要在同一端口重绑
 * `0.0.0.0` / `127.0.0.1`；重绑失败必须回滚并返回可读错误。
 *
 * 该模块不直接依赖 Fastify：`rebind` 由应用装配层注入，便于测试与复用。
 */

import type { AddressInfo } from "node:net";

import { settings } from "./config.js";
import { AppError, errorMessage } from "./lib/errors.js";
import {
  readJsonFileOr,
  writeJsonFileAtomic,
} from "./lib/json.js";
import { KeyedMutex } from "./lib/lock.js";

export interface NetworkSettings {
  lanAccess: boolean;
}

export const DEFAULT_NETWORK_SETTINGS: Readonly<NetworkSettings> = Object.freeze({
  lanAccess: false,
});

export const LOCAL_HOST = "127.0.0.1";
export const LAN_HOST = "0.0.0.0";

/** 把任意 JSON 值规范化为网络设置；缺失/非法字段一律回退为默认（关闭）。 */
export function normalizeNetworkSettings(value: unknown): NetworkSettings {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.lanAccess === "boolean") {
      return { lanAccess: record.lanAccess };
    }
  }
  return { ...DEFAULT_NETWORK_SETTINGS };
}

/** 网络设置文件读写；损坏或缺失时按默认值处理，不覆盖原文件。 */
export class NetworkSettingsStore {
  private readonly filePath: string;

  constructor(filePath: string = settings.appSettingsFile) {
    this.filePath = filePath;
  }

  get path(): string {
    return this.filePath;
  }

  async read(): Promise<NetworkSettings> {
    const raw = await readJsonFileOr<unknown>(this.filePath, null);
    return normalizeNetworkSettings(raw);
  }

  async write(value: NetworkSettings): Promise<void> {
    await writeJsonFileAtomic(this.filePath, {
      lanAccess: value.lanAccess,
    });
  }
}

/** 返回监听地址对应的局域网开关值。 */
export function hostForLanAccess(lanAccess: boolean): string {
  return lanAccess ? LAN_HOST : LOCAL_HOST;
}

/** 由实际监听地址反推局域网开关（`0.0.0.0` / `::` 视为开启）。 */
export function lanAccessForHost(host: string): boolean {
  return host === LAN_HOST || host === "::" || host === "[::]";
}

type ListenOptions = { host: string; port: number };

/** 重绑依赖的最小 Node `http.Server` 结构；便于测试注入。 */
export interface RelistenableServer {
  readonly listening: boolean;
  address(): AddressInfo | string | null;
  close(callback?: (error?: Error) => void): unknown;
  listen(options: ListenOptions, callback?: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAddressInUse(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
  );
}

/**
 * 在同一端口把监听地址切换到 `host`。
 *
 * 只关闭监听句柄、不等待已有连接结束，因此当前正在处理的 PUT 请求可以
 * 继续写出响应；随后立即重新 `listen`。端口释放是异步的，遇到短暂的
 * `EADDRINUSE` 会短暂重试。
 */
export async function rebindListeningHost(
  server: RelistenableServer,
  host: string,
): Promise<void> {
  if (!server.listening) {
    throw new AppError("服务尚未开始监听，无法切换网络设置", {
      statusCode: 500,
    });
  }
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new AppError("无法确定当前监听端口，切换网络设置失败", {
      statusCode: 500,
    });
  }
  const port = address.port;

  // 关闭监听句柄：已有连接（含当前请求）保持不变，只停止接受新连接。
  // 注意不能等待 close 回调——它会等待当前请求结束，造成死锁。
  try {
    server.close();
  } catch (error) {
    throw new AppError(
      `切换监听地址失败：${errorMessage(error)}`,
      { statusCode: 500, expose: true, cause: error },
    );
  }
  await delay(0);

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off("error", onError);
          reject(error);
        };
        server.once("error", onError);
        server.listen({ host, port }, () => {
          server.off("error", onError);
          resolve();
        });
      });
      return;
    } catch (error) {
      lastError = error;
      if (!isAddressInUse(error)) {
        break;
      }
      await delay(25);
    }
  }

  throw new AppError(
    `切换监听地址失败：${errorMessage(lastError)}`,
    { statusCode: 500, expose: true, cause: lastError },
  );
}

export interface NetworkSettingsControllerOptions {
  store?: NetworkSettingsStore;
  /** 实际重绑函数；应用装配层传入真实 server，测试可注入桩。 */
  rebind: (host: string) => Promise<void>;
  /** 启动时已读取的初始值；缺省时首次读取文件。 */
  initial?: NetworkSettings;
}

/** 串行化的网络设置控制器：校验、重绑、持久化与失败回滚。 */
export class NetworkSettingsController {
  private readonly store: NetworkSettingsStore;
  private readonly rebind: (host: string) => Promise<void>;
  private readonly mutex = new KeyedMutex();
  private value: NetworkSettings;

  constructor(options: NetworkSettingsControllerOptions) {
    this.store = options.store ?? new NetworkSettingsStore();
    this.rebind = options.rebind;
    this.value = options.initial
      ? { lanAccess: options.initial.lanAccess }
      : { ...DEFAULT_NETWORK_SETTINGS };
  }

  /** 从设置文件加载初始值并构造控制器。 */
  static async create(
    options: NetworkSettingsControllerOptions,
  ): Promise<NetworkSettingsController> {
    const store = options.store ?? new NetworkSettingsStore();
    const initial = options.initial ?? (await store.read());
    return new NetworkSettingsController({ ...options, store, initial });
  }

  get(): NetworkSettings {
    return { ...this.value };
  }

  async setLanAccess(lanAccess: boolean): Promise<NetworkSettings> {
    return this.mutex.run("network-settings", async () => {
      if (lanAccess === this.value.lanAccess) {
        return this.get();
      }
      const previous = this.value;
      const previousHost = hostForLanAccess(previous.lanAccess);
      const targetHost = hostForLanAccess(lanAccess);

      try {
        await this.rebind(targetHost);
      } catch (error) {
        // 重绑可能已关闭旧监听；尽力恢复旧地址后再报错。
        await this.rebind(previousHost).catch(() => undefined);
        throw new AppError(
          `切换监听地址失败：${errorMessage(error)}`,
          { statusCode: 500, expose: true, cause: error },
        );
      }

      const next: NetworkSettings = { lanAccess };
      try {
        await this.store.write(next);
      } catch (error) {
        await this.rebind(previousHost).catch(() => undefined);
        throw new AppError("保存网络设置失败，已恢复原监听地址", {
          statusCode: 500,
          expose: true,
          cause: error,
        });
      }

      this.value = next;
      return this.get();
    });
  }
}
