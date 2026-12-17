/**
 * 本地登录凭据存储（任务 013 s1）。
 *
 * 账号密码从浏览器 localStorage 迁移到应用统一数据目录，以 Fernet 密文落盘
 * （默认 `settings.credentialsFile`，即 `dataDir/credentials.json`）：
 *
 *   { "version": 1, "items": [{ "username", "password": "<Fernet token>", "lastUsedAt" }] }
 *
 * 安全与一致性：
 * - 密码只以 `ai/crypto.ts` 的 `encryptSecret` 密文落盘，文件 0600、目录 0700；
 * - 列表（`listCredentialMetas`）只返回用户名与最近使用时间，绝不返回密码或密文；
 * - `resolveCredential` 是唯一解密出口，供前端填充登录表单；
 * - 同一文件的读改写由 `KeyedMutex` 串行；损坏 JSON 改名为 `.corrupt-<ts>`
 *   后从空列表恢复，不覆盖、不丢失现场；
 * - 用户名 trim 后不得为空；`lastUsedAt` 按降序排列且在保存/解析时单调递增。
 */

import { readFile, rename } from "node:fs/promises";

import { settings } from "../config.js";
import { decryptSecret, encryptSecret } from "../ai/crypto.js";
import { AppError, errorMessage } from "../lib/errors.js";
import { isNodeError, writeJsonFileAtomic } from "../lib/json.js";
import { KeyedMutex } from "../lib/lock.js";

export interface CredentialMeta {
  username: string;
  /** ISO 8601 时间；保存或解析时更新。 */
  lastUsedAt: string;
}

interface StoredCredential extends CredentialMeta {
  /** Fernet token。 */
  password: string;
}

interface CredentialFile {
  version: 1;
  items: StoredCredential[];
}

export interface CredentialStoreOptions {
  /** 默认 `settings.credentialsFile`；测试可传临时文件。 */
  filePath?: string;
  /** 默认 `settings.aiMasterKeyPath`；测试可与落盘文件一起隔离。 */
  keyPath?: string;
  /** 可注入时钟（毫秒），用于测试单调递增。 */
  now?: () => number;
  /** 仅用于损坏隔离告警；默认 console。 */
  logger?: { warn(message: string): void };
}

/** 同一凭据文件的读改写串行化。 */
const credentialMutex = new KeyedMutex();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function emptyFile(): CredentialFile {
  return { version: 1, items: [] };
}

function sortByLastUsedDesc(items: StoredCredential[]): StoredCredential[] {
  return [...items].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

function toMetas(items: StoredCredential[]): CredentialMeta[] {
  return sortByLastUsedDesc(items).map((item) => ({
    username: item.username,
    lastUsedAt: item.lastUsedAt,
  }));
}

/** 用户名去空白；空字符串拒绝。 */
export function normalizeUsername(username: string): string {
  const name = typeof username === "string" ? username.trim() : "";
  if (!name) {
    throw new AppError("用户名不能为空", { statusCode: 400 });
  }
  return name;
}

function parseTimestamp(item: Record<string, unknown>): number {
  if (typeof item.lastUsedAt !== "string") {
    return Number.NaN;
  }
  return Date.parse(item.lastUsedAt);
}

function validItem(value: unknown): value is StoredCredential {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.username === "string" &&
    value.username.trim() === value.username &&
    value.username !== "" &&
    typeof value.password === "string" &&
    value.password !== "" &&
    Number.isFinite(parseTimestamp(value))
  );
}

/**
 * 下一个 `lastUsedAt`：不早于当前时间，且严格大于文件中已有的最大值，
 * 保证降序排序稳定、同一毫秒内的多次写入仍可区分。
 */
function nextLastUsedAt(items: StoredCredential[], nowMs: number): string {
  let max = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const parsed = Date.parse(item.lastUsedAt);
    if (Number.isFinite(parsed)) {
      max = Math.max(max, parsed);
    }
  }
  const next = max === Number.NEGATIVE_INFINITY ? nowMs : Math.max(nowMs, max + 1);
  return new Date(next).toISOString();
}

export class CredentialStore {
  private readonly filePath: string;
  private readonly keyPath: string;
  private readonly now: () => number;
  private readonly logger: { warn(message: string): void };

  constructor(options: CredentialStoreOptions = {}) {
    this.filePath = options.filePath ?? settings.credentialsFile;
    this.keyPath = options.keyPath ?? settings.aiMasterKeyPath;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? console;
  }

  get path(): string {
    return this.filePath;
  }

  private async quarantine(): Promise<void> {
    const target = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      await rename(this.filePath, target);
      this.logger.warn(`凭据文件损坏，已隔离到 ${target}`);
    } catch (error) {
      this.logger.warn(
        `凭据文件损坏且无法隔离：${errorMessage(error)}`,
      );
    }
  }

  private async readFileState(): Promise<CredentialFile> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return emptyFile();
      }
      await this.quarantine();
      return emptyFile();
    }

    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      await this.quarantine();
      return emptyFile();
    }

    if (
      !isPlainObject(data) ||
      data.version !== 1 ||
      !Array.isArray(data.items)
    ) {
      await this.quarantine();
      return emptyFile();
    }

    const items = data.items.filter(validItem);
    if (items.length !== data.items.length) {
      // 结构损坏：保留可读条目，但把文件隔离，避免继续写入半损坏状态。
      await this.quarantine();
      return { version: 1, items };
    }
    return { version: 1, items };
  }

  private async writeState(state: CredentialFile): Promise<void> {
    try {
      await writeJsonFileAtomic(this.filePath, state, {
        mode: 0o600,
        dirMode: 0o700,
      });
    } catch (error) {
      throw new AppError("无法写入凭据文件", {
        statusCode: 500,
        expose: true,
        cause: error,
      });
    }
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    return credentialMutex.run(this.filePath, task);
  }

  /** 只返回用户名与最近使用时间（按最近使用降序）。 */
  async listCredentialMetas(): Promise<CredentialMeta[]> {
    return this.run(async () => {
      const state = await this.readFileState();
      return toMetas(state.items);
    });
  }

  /** 新增或更新账号密码；密码加密后落盘，返回最新列表。 */
  async saveCredential(
    username: string,
    password: string,
  ): Promise<CredentialMeta[]> {
    const name = normalizeUsername(username);
    if (typeof password !== "string") {
      throw new AppError("密码必须是字符串", { statusCode: 400 });
    }
    return this.run(async () => {
      const state = await this.readFileState();
      const token = await encryptSecret(password, this.keyPath);
      const lastUsedAt = nextLastUsedAt(state.items, this.now());
      const index = state.items.findIndex((item) => item.username === name);
      const record: StoredCredential = {
        username: name,
        password: token,
        lastUsedAt,
      };
      if (index >= 0) {
        state.items[index] = record;
      } else {
        state.items.push(record);
      }
      await this.writeState(state);
      return toMetas(state.items);
    });
  }

  /** 解密指定账号密码；不存在返回 null。解析同时更新 `lastUsedAt`。 */
  async resolveCredential(username: string): Promise<string | null> {
    const name = normalizeUsername(username);
    return this.run(async () => {
      const state = await this.readFileState();
      const item = state.items.find((entry) => entry.username === name);
      if (!item) {
        return null;
      }
      const plaintext = await decryptSecret(item.password, this.keyPath);
      item.lastUsedAt = nextLastUsedAt(state.items, this.now());
      await this.writeState(state);
      return plaintext;
    });
  }

  /** 删除指定账号；返回剩余列表。 */
  async removeCredential(username: string): Promise<CredentialMeta[]> {
    const name = normalizeUsername(username);
    return this.run(async () => {
      const state = await this.readFileState();
      const next = state.items.filter((item) => item.username !== name);
      if (next.length !== state.items.length) {
        state.items = next;
        await this.writeState(state);
      }
      return toMetas(state.items);
    });
  }

  /** 清空全部账号（保留空文件结构）。 */
  async clearCredentials(): Promise<void> {
    await this.run(async () => {
      await this.writeState(emptyFile());
    });
  }
}

/** 进程级默认存储（路由使用）。 */
export const credentialStore = new CredentialStore();
