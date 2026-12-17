/**
 * 课程数据磁盘缓存管理器（对齐原 Python `cache/cache_manager.py`）。
 *
 * 每个选课模式（free/plan/depart/school）一个 JSON 文件，落盘格式与旧版一致：
 * `{ version, cachedAt, expiresAt, count, courses }`，默认 TTL 3 天。任务 016 起
 * 额外持久化抓取响应的学期 `planCode`（`zxjxjhh`）；任务 018 起持久化人数刷新
 * 时间 `enrollmentsUpdatedAt`（毫秒）；旧文件缺失这些字段仍可读。
 * 缓存目录改为用户 cache（`COURSE_CACHE_DIR`，默认
 * `~/.cache/scu-course-tool/courses`），不写项目目录或安装目录。
 *
 * 行为对齐：
 * - 读取时过期或版本不符直接删除文件并返回 null；
 * - 损坏文件删除并返回 null，不抛异常；
 * - 写入失败仅记录并忽略（不影响主流程）；
 * - 余量补丁遍历所有模式文件，仅更新 `enrolled`。
 */

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { settings } from "../config.js";
import { ensureDir, isNodeError, readJsonFile, removeFileIfExists, writeJsonFileAtomic } from "../lib/json.js";
import { courseInfoSchema, type CourseInfo } from "../models/schemas.js";

/** 余量补丁条目；`enrolled` 缺失时跳过（对齐 Python `upd.get("enrolled")`）。 */
export interface EnrollmentPatch {
  course_code: string;
  seq_code: string;
  enrolled?: number | null;
}

/** 磁盘缓存格式版本；与旧版保持一致。 */
export const COURSE_CACHE_VERSION = 1;
/** 默认磁盘缓存 TTL：3 天（秒）。 */
export const COURSE_CACHE_TTL_SECONDS = 3 * 24 * 60 * 60;

export interface CourseCacheEntry {
  version: number;
  cachedAt: number;
  expiresAt: number;
  count: number;
  courses: CourseInfo[];
  /** 抓取该模式时教务返回的学期（`zxjxjhh`）；旧缓存文件可能缺失。 */
  planCode?: string;
  /**
   * 已选人数（`enrolled`）最近一次刷新时间，毫秒级 Unix 时间戳。
   * 旧缓存文件可能缺失，缺失时视为「未知/过期」。
   */
  enrollmentsUpdatedAt?: number;
}

export interface CourseCacheInfo {
  exists: boolean;
  mode: string;
  cachedAt?: number;
  expiresAt?: number;
  ttlRemaining?: number;
  courseCount?: number;
  expired?: boolean;
  fileSize?: number;
  error?: string;
}

export interface CourseCacheOptions {
  /** 缓存目录，默认 `settings.courseCacheDir`。 */
  dir?: string;
  /** TTL 秒数，默认 3 天；测试可缩短。 */
  ttlSeconds?: number;
  /** 可注入时钟（毫秒），默认 `Date.now`。 */
  now?: () => number;
}

/**
 * 文件系统课程缓存。
 *
 * 与原 Python 版不同，Node 侧读写均为异步；对外语义（文件格式、TTL、
 * 过期/损坏清理与余量补丁）保持不变。
 */
export class CourseCache {
  readonly dir: string;
  readonly ttlSeconds: number;
  private readonly now: () => number;

  constructor(options: CourseCacheOptions = {}) {
    this.dir = options.dir ?? settings.courseCacheDir;
    this.ttlSeconds = options.ttlSeconds ?? COURSE_CACHE_TTL_SECONDS;
    this.now = options.now ?? Date.now;
  }

  pathFor(mode: string): string {
    return join(this.dir, `${mode}.json`);
  }

  private async ensureCacheDir(): Promise<void> {
    await ensureDir(this.dir);
  }

  private nowSeconds(): number {
    return this.now() / 1000;
  }

  /** 读取指定模式的缓存；过期、版本不符或损坏时删除并返回 null。 */
  async get(mode: string): Promise<CourseInfo[] | null> {
    await this.ensureCacheDir();
    const path = this.pathFor(mode);

    let data: unknown;
    try {
      data = await readJsonFile<unknown>(path);
    } catch {
      await removeFileIfExists(path).catch(() => undefined);
      return null;
    }
    if (data === null) {
      return null;
    }

    try {
      const record = data as Partial<CourseCacheEntry>;
      const cachedAt = Number(record.cachedAt ?? 0);
      if (this.nowSeconds() - cachedAt > this.ttlSeconds) {
        await removeFileIfExists(path).catch(() => undefined);
        return null;
      }
      if (record.version !== COURSE_CACHE_VERSION) {
        await removeFileIfExists(path).catch(() => undefined);
        return null;
      }
      const raw = Array.isArray(record.courses) ? record.courses : [];
      const courses: CourseInfo[] = [];
      for (const item of raw) {
        // 任一课程校验失败视为整个缓存损坏（与原 `model_validate` 一致）。
        courses.push(courseInfoSchema.parse(item));
      }
      return courses;
    } catch {
      await removeFileIfExists(path).catch(() => undefined);
      return null;
    }
  }

  /**
   * 覆盖写入指定模式的缓存。写入失败仅忽略。
   *
   * `enrollmentsUpdatedAt` 为人数刷新时间（毫秒）；省略表示「未知/过期」，
   * 由后续 `updateEnrollments` 或全量抓取后的刷新补齐。
   */
  async set(
    mode: string,
    courses: readonly CourseInfo[],
    planCode?: string,
    enrollmentsUpdatedAt?: number,
  ): Promise<void> {
    await this.ensureCacheDir();
    const now = this.nowSeconds();
    const entry: CourseCacheEntry = {
      version: COURSE_CACHE_VERSION,
      cachedAt: now,
      expiresAt: now + this.ttlSeconds,
      count: courses.length,
      courses: [...courses],
    };
    if (planCode) {
      entry.planCode = planCode;
    }
    if (
      enrollmentsUpdatedAt !== undefined &&
      Number.isFinite(enrollmentsUpdatedAt)
    ) {
      entry.enrollmentsUpdatedAt = enrollmentsUpdatedAt;
    }
    try {
      await writeJsonFileAtomic(this.pathFor(mode), entry);
    } catch {
      // 缓存写入失败不应影响主流程（与 Python 版一致）。
    }
  }

  /**
   * 读取缓存中持久化的学期（`zxjxjhh`）。
   *
   * 校验版本与 TTL 后返回非空 `planCode`；旧文件缺字段、过期、版本不符或
   * 文件损坏时返回 `null`。与 `get` 不同，这里不删除旧缓存，
   * 以免仅因缺少学期字段就丢掉仍可用的课程数据。
   */
  async getPlanCode(mode: string): Promise<string | null> {
    await this.ensureCacheDir();
    const path = this.pathFor(mode);

    let data: unknown;
    try {
      data = await readJsonFile<unknown>(path);
    } catch {
      return null;
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      return null;
    }

    const record = data as Partial<CourseCacheEntry>;
    const cachedAt = Number(record.cachedAt ?? 0);
    if (this.nowSeconds() - cachedAt > this.ttlSeconds) {
      return null;
    }
    if (record.version !== COURSE_CACHE_VERSION) {
      return null;
    }
    const planCode =
      typeof record.planCode === "string" ? record.planCode.trim() : "";
    return planCode || null;
  }

  /**
   * 读取已选人数刷新时间（毫秒级 Unix 时间戳）。
   *
   * 缓存过期、版本不符、文件损坏或缺少 `enrollmentsUpdatedAt`（旧缓存）时
   * 返回 `null`；与 `getPlanCode` 一样不删除旧文件。
   */
  async getEnrollmentsUpdatedAt(mode: string): Promise<number | null> {
    await this.ensureCacheDir();
    const path = this.pathFor(mode);

    let data: unknown;
    try {
      data = await readJsonFile<unknown>(path);
    } catch {
      return null;
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      return null;
    }

    const record = data as Partial<CourseCacheEntry>;
    const cachedAt = Number(record.cachedAt ?? 0);
    if (this.nowSeconds() - cachedAt > this.ttlSeconds) {
      return null;
    }
    if (record.version !== COURSE_CACHE_VERSION) {
      return null;
    }
    const updatedAt = record.enrollmentsUpdatedAt;
    return typeof updatedAt === "number" && Number.isFinite(updatedAt)
      ? updatedAt
      : null;
  }

  /**
   * 判断某模式的人数记录是否过期。
   *
   * 缺失 `enrollmentsUpdatedAt`（旧缓存/未知）或记录早于 `maxAgeSeconds` 时
   * 返回 `true`；读取异常按过期处理，避免刷新逻辑被吞掉。
   */
  async isEnrollmentStale(
    mode: string,
    maxAgeSeconds: number,
  ): Promise<boolean> {
    let updatedAt: number | null;
    try {
      updatedAt = await this.getEnrollmentsUpdatedAt(mode);
    } catch {
      return true;
    }
    if (updatedAt === null) {
      return true;
    }
    return this.now() - updatedAt > maxAgeSeconds * 1000;
  }

  /** 删除缓存；`mode` 为空时删除所有 JSON 文件。返回删除文件数。 */
  async delete(mode?: string | null): Promise<number> {
    await this.ensureCacheDir();
    if (mode) {
      const path = this.pathFor(mode);
      try {
        await stat(path);
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          return 0;
        }
        throw error;
      }
      await removeFileIfExists(path);
      return 1;
    }

    let entries: string[];
    try {
      entries = await readdir(this.dir);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return 0;
      }
      throw error;
    }
    const files = entries.filter((name) => name.endsWith(".json"));
    await Promise.all(
      files.map((name) =>
        removeFileIfExists(join(this.dir, name)).catch(() => undefined),
      ),
    );
    return files.length;
  }

  /** 批量更新所有模式缓存中的 `enrolled`，返回实际变化的条目数。 */
  async updateEnrollments(
    updates: readonly EnrollmentPatch[],
  ): Promise<number> {
    await this.ensureCacheDir();
    let totalUpdated = 0;

    let entries: string[];
    try {
      entries = await readdir(this.dir);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return 0;
      }
      throw error;
    }

    for (const name of entries) {
      if (!name.endsWith(".json")) {
        continue;
      }
      const path = join(this.dir, name);
      let data: Record<string, unknown>;
      try {
        const parsed = await readJsonFile<unknown>(path);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          continue;
        }
        data = parsed as Record<string, unknown>;
      } catch {
        continue;
      }

      const courses = Array.isArray(data.courses)
        ? (data.courses as Array<Record<string, unknown>>)
        : [];
      let changed = false;
      let matched = false;

      for (const update of updates) {
        if (update.enrolled === null || update.enrolled === undefined) {
          continue;
        }
        for (const course of courses) {
          if (
            course.course_code === update.course_code &&
            course.seq_code === update.seq_code
          ) {
            matched = true;
            const old = Number(course.enrolled ?? 0);
            course.enrolled = update.enrolled;
            if (old !== update.enrolled) {
              changed = true;
              totalUpdated += 1;
            }
            break;
          }
        }
      }

      if (matched) {
        // 只要写入了实时人数，即使值未变化也标记为已刷新（任务 018）。
        data.enrollmentsUpdatedAt = this.now();
      }

      if (changed || matched) {
        try {
          await writeJsonFileAtomic(path, data);
        } catch {
          // 单个文件写入失败不影响其它模式。
        }
      }
    }

    return totalUpdated;
  }

  /** 获取单个模式的缓存状态（时间戳为毫秒）。 */
  async info(mode: string): Promise<CourseCacheInfo> {
    await this.ensureCacheDir();
    const path = this.pathFor(mode);

    let fileSize: number;
    try {
      const fileInfo = await stat(path);
      fileSize = fileInfo.size;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return { exists: false, mode };
      }
      return { exists: false, mode, error: String(error) };
    }

    try {
      const data = await readJsonFile<Record<string, unknown>>(path);
      if (data === null) {
        return { exists: false, mode };
      }
      const cachedAt = Number(data.cachedAt ?? 0);
      const expiresAt = Number(data.expiresAt ?? 0);
      const now = this.nowSeconds();
      return {
        exists: true,
        mode,
        cachedAt: Math.trunc(cachedAt * 1000),
        expiresAt: Math.trunc(expiresAt * 1000),
        ttlRemaining: Math.max(0, Math.trunc((expiresAt - now) * 1000)),
        courseCount: Number(data.count ?? 0),
        expired: now - cachedAt > this.ttlSeconds,
        fileSize,
      };
    } catch (error) {
      return { exists: false, mode, error: String(error) };
    }
  }

  /** 获取所有模式缓存状态（按文件名排序）。 */
  async allInfo(): Promise<CourseCacheInfo[]> {
    await this.ensureCacheDir();
    let entries: string[];
    try {
      entries = await readdir(this.dir);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const modes = entries
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .sort();
    return Promise.all(modes.map((mode) => this.info(mode)));
  }
}

/** 进程级默认缓存实例（目录取 `COURSE_CACHE_DIR`）。 */
export const courseCache = new CourseCache();
