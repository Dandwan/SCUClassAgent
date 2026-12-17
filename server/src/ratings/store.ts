/**
 * 评价数据单例状态：启用开关、zip 导入、删除与状态汇总。
 *
 * 数据布局（均在项目外）：
 *
 * - `RATINGS_DIR/data/`：导入后校验通过的 manifest 与三个 jsonl。
 * - `RATINGS_DIR` 同级 `ratings.json`：启用开关与数据版本/导入时间。
 *
 * 导入流程：限制 zip 大小 → 校验压缩包条目（四个根文件白名单、拒绝路径穿越/
 * 绝对路径/反斜杠/目录/符号链接）→ 解压到 `RATINGS_DIR` 下的临时目录 →
 * `loader.loadFromDir` 校验 schema/行数/sha256 → 原子替换 `data/` → 写入启用
 * 状态。任一步失败都删除临时目录并保留旧数据；替换后写状态失败会回滚旧目录。
 * 删除只删本机导入的数据。zip 读取只用纯 JS 的 `fflate`，不引入原生模块。
 */

import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { unzipSync, type UnzipFileInfo } from "fflate";

import { settings } from "../config.js";
import { errorMessage } from "../lib/errors.js";
import {
  ensureDir,
  isNodeError,
  writeFileAtomic,
} from "../lib/json.js";
import type { RatingsStatus } from "../models/schemas.js";
import {
  isPlainObject,
  loadFromDir,
  readManifest,
  RatingsLoadError,
  stringOrEmpty,
  type JsonObject,
  type RatingsData,
} from "./loader.js";

/** 允许出现在导入 zip 根目录的文件（恰好这四个，不允许多也不允许少）。 */
export const ALLOWED_FILES: ReadonlySet<string> = new Set([
  "manifest.json",
  "teachers.jsonl",
  "courses.jsonl",
  "evaluations.jsonl",
]);

/** 解压后总大小安全上限，避免 zip 炸弹；正常成品约 40 MB。 */
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

const STATE_FILENAME = "ratings.json";

export class RatingsImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RatingsImportError";
  }
}

export interface RatingsStoreOptions {
  /** 默认读取 `settings.ratingsDir`；测试可传固定临时目录。 */
  baseDir?: string | (() => string);
  /** 默认读取 `settings.ratingsMaxZipMb`。 */
  maxZipMb?: number | (() => number);
  /** 仅用于告警日志；默认 console。 */
  logger?: { warn(message: string): void };
}

function utcNowIso(): string {
  // 对齐 Python `datetime.now(timezone.utc).isoformat()`：
  // 2026-12-16T12:34:56.789000+00:00（6 位微秒 + 显式 +00:00）。
  const iso = new Date().toISOString();
  const withoutZ = iso.endsWith("Z") ? iso.slice(0, -1) : iso;
  const [datePart, timePart = "00:00:00"] = withoutZ.split("T");
  const [clock, millis = "000"] = timePart.split(".");
  return `${datePart}T${clock}.${millis.padEnd(3, "0")}000+00:00`;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function symlinkEntry(info: UnzipFileInfo): boolean {
  // 与 Python `_is_symlink` 等价：Unix 文件类型的 top 16 bits 为 0o120000。
  return ((info.attrs >>> 16) & 0o170000) === 0o120000;
}

export class RatingsStore {
  private readonly options: RatingsStoreOptions;
  private readonly logger: { warn(message: string): void };
  private cached: RatingsData | null = null;
  private cachedError: string | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: RatingsStoreOptions = {}) {
    this.options = options;
    this.logger = options.logger ?? console;
  }

  // ── 路径 ───────────────────────────────────────────────────

  baseDir(): string {
    const configured = this.options.baseDir;
    if (typeof configured === "function") {
      return configured();
    }
    if (typeof configured === "string") {
      return configured;
    }
    return settings.ratingsDir;
  }

  dataDir(): string {
    return join(this.baseDir(), "data");
  }

  statePath(): string {
    return join(dirname(this.baseDir()), STATE_FILENAME);
  }

  // ── 串行化 ─────────────────────────────────────────────────

  /** 所有读写状态的操作串行执行；内部实现不重复调用公共方法以避免死锁。 */
  private withLock<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // ── 状态文件 ───────────────────────────────────────────────

  private async readStateUnlocked(): Promise<JsonObject> {
    const path = this.statePath();
    if (!(await isFile(path))) {
      return { enabled: false };
    }
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      this.logger.warn(`读取评价启用状态失败：${errorMessage(error)}`);
      return { enabled: false };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : { enabled: false };
    } catch (error) {
      this.logger.warn(`读取评价启用状态失败：${errorMessage(error)}`);
      return { enabled: false };
    }
  }

  private async writeStateUnlocked(state: JsonObject): Promise<void> {
    const path = this.statePath();
    await ensureDir(dirname(path), 0o700);
    await writeFileAtomic(path, JSON.stringify(state), {
      mode: 0o600,
      dirMode: 0o700,
    });
  }

  // ── 数据状态 ───────────────────────────────────────────────

  private async dataPresentUnlocked(): Promise<boolean> {
    const directory = this.dataDir();
    for (const name of ALLOWED_FILES) {
      if (!(await isFile(join(directory, name)))) {
        return false;
      }
    }
    return true;
  }

  private async isEnabledUnlocked(): Promise<boolean> {
    const state = await this.readStateUnlocked();
    return Boolean(state.enabled) && (await this.dataPresentUnlocked());
  }

  /** 清空内存缓存（测试用；不删除磁盘数据）。 */
  reset(): void {
    this.cached = null;
    this.cachedError = null;
  }

  /** 惰性加载并返回索引；未启用或校验失败返回 null。 */
  async getData(): Promise<RatingsData | null> {
    return this.withLock(() => this.getDataUnlocked());
  }

  private async getDataUnlocked(): Promise<RatingsData | null> {
    if (!(await this.isEnabledUnlocked())) {
      return null;
    }
    if (this.cached !== null) {
      return this.cached;
    }
    try {
      const data = await loadFromDir(this.dataDir());
      this.cached = data;
      this.cachedError = null;
      return data;
    } catch (error) {
      if (error instanceof RatingsLoadError) {
        this.cachedError = error.message;
        this.logger.warn(`评价数据加载失败：${error.message}`);
        return null;
      }
      throw error;
    }
  }

  /** 返回是否启用、数据版本、统计与导入时间。 */
  async status(): Promise<RatingsStatus> {
    return this.withLock(() => this.statusUnlocked());
  }

  private async statusUnlocked(): Promise<RatingsStatus> {
    const state = await this.readStateUnlocked();
    let present = await this.dataPresentUnlocked();
    let counts = { teachers: 0, courses: 0, evaluations: 0 };
    let schemaVersion: number | null = null;
    let generatedAt: string | null = null;
    let source = "";
    let error: string | null = null;

    if (present) {
      try {
        const manifest = await readManifest(this.dataDir());
        const rawCounts = isPlainObject(manifest.counts)
          ? manifest.counts
          : {};
        counts = {
          teachers: countValue(rawCounts.teachers),
          courses: countValue(rawCounts.courses),
          evaluations: countValue(rawCounts.evaluations),
        };
        schemaVersion =
          typeof manifest.schema_version === "number"
            ? manifest.schema_version
            : null;
        generatedAt =
          typeof manifest.generated_at === "string"
            ? manifest.generated_at
            : null;
        source = stringOrEmpty(manifest.source);
      } catch (caught) {
        if (!(caught instanceof RatingsLoadError)) {
          throw caught;
        }
        present = false;
        error = `评价数据无法读取：${caught.message}`;
      }
    }

    const enabled = Boolean(state.enabled) && present;
    const importedAt =
      present && typeof state.imported_at === "string"
        ? state.imported_at
        : null;

    return {
      enabled,
      data_present: present,
      schema_version: present ? schemaVersion : null,
      generated_at: present ? generatedAt : null,
      imported_at: importedAt,
      source: present ? source : "",
      counts: present
        ? counts
        : { teachers: 0, courses: 0, evaluations: 0 },
      error,
    };
  }

  // ── zip 导入 ───────────────────────────────────────────────

  private maxZipMbValue(): number {
    const configured = this.options.maxZipMb;
    const value =
      typeof configured === "function"
        ? configured()
        : configured ?? settings.ratingsMaxZipMb;
    return Math.max(0, Math.trunc(value));
  }

  private validateZip(content: Uint8Array): UnzipFileInfo[] {
    const maxMb = this.maxZipMbValue();
    const maxBytes = maxMb * 1024 * 1024;
    if (content.length > maxBytes) {
      throw new RatingsImportError(`zip 超过大小限制（${maxMb} MB）`);
    }

    const infos: UnzipFileInfo[] = [];
    try {
      unzipSync(content, {
        filter: (file) => {
          infos.push(file);
          return false;
        },
      });
    } catch {
      throw new RatingsImportError("zip 文件已损坏或格式不正确");
    }

    const names = infos.map((info) => info.name);
    if (new Set(names).size !== names.length) {
      throw new RatingsImportError("zip 中存在重复文件名");
    }

    for (const name of names) {
      const parts = name.split("/");
      if (name.startsWith("/") || parts.includes("..") || name.includes("\\")) {
        throw new RatingsImportError(`zip 条目包含非法路径：${name}`);
      }
      if (name.includes("/") || !ALLOWED_FILES.has(name)) {
        throw new RatingsImportError(
          "zip 只允许 manifest.json、teachers.jsonl、courses.jsonl、" +
            "evaluations.jsonl 四个文件",
        );
      }
    }

    for (const info of infos) {
      if (info.name.endsWith("/")) {
        throw new RatingsImportError(`zip 条目不能是目录：${info.name}`);
      }
      if (symlinkEntry(info)) {
        throw new RatingsImportError(
          `zip 条目不能是符号链接：${info.name}`,
        );
      }
    }

    const missing = [...ALLOWED_FILES]
      .filter((name) => !names.includes(name))
      .sort();
    if (missing.length > 0) {
      throw new RatingsImportError(`zip 缺少文件：${missing.join("、")}`);
    }

    const total = infos.reduce((sum, info) => sum + info.originalSize, 0);
    if (total > MAX_UNCOMPRESSED_BYTES) {
      throw new RatingsImportError("zip 解压后体积超过安全上限");
    }

    return infos;
  }

  private async extract(content: Uint8Array): Promise<string> {
    const infos = this.validateZip(content);
    const base = this.baseDir();
    await ensureDir(base, 0o700);
    const staging = await mkdtemp(join(base, ".import-"));
    try {
      let files: Record<string, Uint8Array>;
      try {
        files = unzipSync(content);
      } catch (error) {
        throw new RatingsImportError(
          `解压 zip 失败：${errorMessage(error)}`,
        );
      }
      for (const info of infos) {
        const payload = files[info.name];
        if (!payload) {
          throw new RatingsImportError(
            `解压 ${info.name} 失败：文件内容缺失`,
          );
        }
        await writeFile(join(staging, info.name), payload);
      }
      return staging;
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      if (error instanceof RatingsImportError) {
        throw error;
      }
      throw new RatingsImportError(`解压 zip 失败：${errorMessage(error)}`);
    }
  }

  /** 校验并原子安装 zip，成功后自动启用。失败不影响旧数据。 */
  async importZip(content: Uint8Array): Promise<RatingsStatus> {
    return this.withLock(async () => {
      const staging = await this.extract(content);

      let data: RatingsData;
      try {
        data = await loadFromDir(staging);
      } catch (error) {
        await rm(staging, { recursive: true, force: true });
        if (error instanceof RatingsLoadError) {
          throw new RatingsImportError(`评价数据校验失败：${error.message}`);
        }
        throw error;
      }

      const base = this.baseDir();
      const target = this.dataDir();
      let backup: string | null = null;

      try {
        if (await pathExists(target)) {
          backup = join(base, `.backup-${randomUUID().replaceAll("-", "")}`);
          await rename(target, backup);
        }
        try {
          await rename(staging, target);
          const state: JsonObject = {
            enabled: true,
            schema_version: data.schema_version,
            generated_at: data.generated_at,
            imported_at: utcNowIso(),
            source: data.source,
          };
          await this.writeStateUnlocked(state);
        } catch (error) {
          await rm(target, { recursive: true, force: true });
          if (backup !== null && (await pathExists(backup))) {
            await rename(backup, target);
          }
          throw error;
        }
      } catch (error) {
        if (error instanceof RatingsImportError) {
          throw error;
        }
        throw new RatingsImportError(
          `安装评价数据失败：${errorMessage(error)}`,
        );
      } finally {
        await rm(staging, { recursive: true, force: true });
      }

      if (backup !== null) {
        try {
          await rm(backup, { recursive: true, force: true });
        } catch {
          // 清理旧备份失败不影响已安装的新数据。
        }
      }

      this.cached = data;
      this.cachedError = null;
      return this.statusUnlocked();
    });
  }

  // ── 启用 / 删除 ────────────────────────────────────────────

  async setEnabled(enabled: boolean): Promise<RatingsStatus> {
    return this.withLock(async () => {
      const state = await this.readStateUnlocked();
      if (enabled) {
        if (!(await this.dataPresentUnlocked())) {
          throw new RatingsImportError("尚未导入评价数据");
        }
        let data: RatingsData;
        try {
          data = await loadFromDir(this.dataDir());
        } catch (error) {
          if (error instanceof RatingsLoadError) {
            throw new RatingsImportError(
              `评价数据校验失败：${error.message}`,
            );
          }
          throw error;
        }
        this.cached = data;
        this.cachedError = null;
        if (!Object.prototype.hasOwnProperty.call(state, "schema_version")) {
          state.schema_version = data.schema_version;
        }
        if (!Object.prototype.hasOwnProperty.call(state, "generated_at")) {
          state.generated_at = data.generated_at;
        }
        if (!Object.prototype.hasOwnProperty.call(state, "source")) {
          state.source = data.source;
        }
      }
      state.enabled = Boolean(enabled);
      await this.writeStateUnlocked(state);
      return this.statusUnlocked();
    });
  }

  /** 删除本机导入的数据与启用状态；可重复调用。 */
  async delete(): Promise<RatingsStatus> {
    return this.withLock(async () => {
      const target = this.dataDir();
      try {
        const info = await lstat(target);
        if (info.isDirectory() && !info.isSymbolicLink()) {
          await rm(target, { recursive: true, force: true });
        } else {
          await unlink(target);
        }
      } catch (error) {
        if (!(isNodeError(error) && error.code === "ENOENT")) {
          throw error;
        }
      }

      const statePath = this.statePath();
      try {
        await unlink(statePath);
      } catch (error) {
        if (!(isNodeError(error) && error.code === "ENOENT")) {
          this.logger.warn(`删除评价启用状态失败：${errorMessage(error)}`);
        }
      }

      this.cached = null;
      this.cachedError = null;
      return this.statusUnlocked();
    });
  }

}

function countValue(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : 0;
}

const store = new RatingsStore();

export function getStore(): RatingsStore {
  return store;
}
