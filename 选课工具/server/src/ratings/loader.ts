/**
 * 评价数据加载、校验与内存索引。
 *
 * 从数据目录读取 `manifest.json`、`teachers.jsonl`、`courses.jsonl`、
 * `evaluations.jsonl`，校验：
 *
 * - manifest 的 `schema_version` 受支持；
 * - manifest 声明的每个文件均存在，sha256 与行数一致；
 * - manifest 的 `counts` 与实际行数一致；
 * - 每行是可解析的 JSON 对象；
 * - 教师/课程/评价记录具备索引所需的最小字段。
 *
 * 任一校验失败即抛 `RatingsLoadError`，调用方不得使用部分数据。加载成功后
 * 建立按 key/id 的索引，供搜索与匹配使用。本模块只读本机文件，不访问网络。
 */

import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { errorMessage } from "../lib/errors.js";

export type JsonObject = Record<string, unknown>;

export class RatingsLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RatingsLoadError";
  }
}

export const MANIFEST_FILE = "manifest.json";
export const SCHEMA_VERSION = 1;
export const SUPPORTED_SCHEMA_VERSIONS: ReadonlySet<number> = new Set([
  SCHEMA_VERSION,
]);

/** 文件名 → manifest.counts 中的键。顺序与 Python `JSONL_FILES` 一致。 */
export const JSONL_FILES: Readonly<Record<string, string>> = Object.freeze({
  "teachers.jsonl": "teachers",
  "courses.jsonl": "courses",
  "evaluations.jsonl": "evaluations",
});

const SHA256_RE = /^[0-9a-fA-F]{64}$/;

// ── 通用类型守卫 / 取值 ─────────────────────────────────────

export function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asObject(value: unknown): JsonObject | null {
  return isPlainObject(value) ? value : null;
}

export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function asInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 近似 Python `str(value or "")`，用于展示字段兜底。 */
export function stringOrEmpty(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (
    value === null ||
    value === undefined ||
    value === false ||
    value === 0 ||
    value === ""
  ) {
    return "";
  }
  return String(value);
}

/** 数组长度；非数组按 0 处理（对齐调用方 `len(x or [])` 的常见用法）。 */
export function listLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** 把未知值转成「整数或默认值」。 */
export function intOrDefault(value: unknown, fallback: number): number {
  const parsed = asInteger(value);
  return parsed === null ? fallback : parsed;
}

// ── 数据索引 ─────────────────────────────────────────────────

export interface RatingsCounts {
  teachers: number;
  courses: number;
  evaluations: number;
}

export interface RatingsData {
  manifest: JsonObject;
  schema_version: number;
  generated_at: string;
  source: string;
  counts: RatingsCounts;
  teachers: JsonObject[];
  courses: JsonObject[];
  teachers_by_key: Map<string, JsonObject>;
  teachers_by_name: Map<string, JsonObject[]>;
  courses_by_key: Map<string, JsonObject>;
  evals_by_id: Map<string, JsonObject>;
  evals_by_teacher_key: Map<string, JsonObject[]>;
  evals_by_course_key: Map<string, JsonObject[]>;
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(directory: string): Promise<boolean> {
  try {
    return (await stat(directory)).isDirectory();
  } catch {
    return false;
  }
}

async function sha256File(filePath: string): Promise<string> {
  const buffer = await readFile(filePath);
  return createHash("sha256").update(buffer).digest("hex");
}

async function readJsonObject(
  filePath: string,
  label: string,
): Promise<JsonObject> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new RatingsLoadError(`无法读取 ${label}：${errorMessage(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new RatingsLoadError(
      `${label} 不是合法 JSON：${errorMessage(error)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new RatingsLoadError(`${label} 必须是 JSON 对象`);
  }
  return parsed;
}

async function readJsonl(
  filePath: string,
  label: string,
): Promise<JsonObject[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new RatingsLoadError(`无法读取 ${label}：${errorMessage(error)}`);
  }

  const rows: JsonObject[] = [];
  const lines = raw.split(/\r\n|\r|\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      continue;
    }
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch (error) {
      throw new RatingsLoadError(
        `${label} 第 ${index + 1} 行不是合法 JSON：${errorMessage(error)}`,
      );
    }
    if (!isPlainObject(row)) {
      throw new RatingsLoadError(`${label} 第 ${index + 1} 行必须是 JSON 对象`);
    }
    rows.push(row);
  }
  return rows;
}

function formatRepr(value: unknown): string {
  if (value === undefined || value === null) {
    return "None";
  }
  if (typeof value === "string") {
    return `'${value}'`;
  }
  return String(value);
}

/** 校验 manifest 结构（不校验各数据文件的 sha256/行数）。 */
export function validateManifest(manifest: JsonObject): void {
  const version = manifest.schema_version;
  if (
    typeof version !== "number" ||
    !SUPPORTED_SCHEMA_VERSIONS.has(version)
  ) {
    throw new RatingsLoadError(
      `不支持的 schema_version：${formatRepr(version)}` +
        `（支持 ${[...SUPPORTED_SCHEMA_VERSIONS]
          .sort((a, b) => a - b)
          .join(", ")}）`,
    );
  }

  const files = manifest.files;
  if (!isPlainObject(files)) {
    throw new RatingsLoadError("manifest 缺少 files 字段");
  }

  for (const filename of Object.keys(JSONL_FILES)) {
    const info = files[filename];
    if (!isPlainObject(info)) {
      throw new RatingsLoadError(`manifest 缺少 ${filename} 的校验信息`);
    }
    const rows = asInteger(info.rows);
    if (rows === null || rows < 0) {
      throw new RatingsLoadError(`manifest 中 ${filename} 的 rows 非法`);
    }
    const sha = info.sha256;
    if (typeof sha !== "string" || !SHA256_RE.test(sha)) {
      throw new RatingsLoadError(`manifest 中 ${filename} 的 sha256 非法`);
    }
  }

  const counts = manifest.counts;
  if (!isPlainObject(counts)) {
    throw new RatingsLoadError("manifest 缺少 counts 字段");
  }
  for (const key of Object.values(JSONL_FILES)) {
    const value = asInteger(counts[key]);
    if (value === null || value < 0) {
      throw new RatingsLoadError(`manifest 中 counts.${key} 非法`);
    }
  }
}

/** 读取并校验 manifest 结构（不校验各数据文件的 sha256/行数）。 */
export async function readManifest(dataDir: string): Promise<JsonObject> {
  const path = join(dataDir, MANIFEST_FILE);
  if (!(await isFile(path))) {
    throw new RatingsLoadError(`缺少 ${MANIFEST_FILE}`);
  }
  const manifest = await readJsonObject(path, MANIFEST_FILE);
  validateManifest(manifest);
  return manifest;
}

interface IndexResult {
  teachers_by_key: Map<string, JsonObject>;
  teachers_by_name: Map<string, JsonObject[]>;
  courses_by_key: Map<string, JsonObject>;
  evals_by_id: Map<string, JsonObject>;
  evals_by_teacher_key: Map<string, JsonObject[]>;
  evals_by_course_key: Map<string, JsonObject[]>;
}

function appendToIndex(
  index: Map<string, JsonObject[]>,
  key: string,
  value: JsonObject,
): void {
  const existing = index.get(key);
  if (existing) {
    existing.push(value);
  } else {
    index.set(key, [value]);
  }
}

function buildIndex(
  teachers: JsonObject[],
  courses: JsonObject[],
  evaluations: JsonObject[],
): IndexResult {
  const teachersByKey = new Map<string, JsonObject>();
  const teachersByName = new Map<string, JsonObject[]>();
  for (const teacher of teachers) {
    const key = teacher.key;
    const name = teacher.name;
    if (typeof key !== "string" || key.length === 0) {
      throw new RatingsLoadError("teachers.jsonl 存在缺少 key 的记录");
    }
    if (typeof name !== "string" || name.length === 0) {
      throw new RatingsLoadError(`教师 ${key} 缺少 name`);
    }
    teachersByKey.set(key, teacher);
    appendToIndex(teachersByName, name, teacher);
  }

  const coursesByKey = new Map<string, JsonObject>();
  for (const course of courses) {
    const key = course.key;
    if (typeof key !== "string" || key.length === 0) {
      throw new RatingsLoadError("courses.jsonl 存在缺少 key 的记录");
    }
    coursesByKey.set(key, course);
  }

  const evalsById = new Map<string, JsonObject>();
  const evalsByTeacherKey = new Map<string, JsonObject[]>();
  const evalsByCourseKey = new Map<string, JsonObject[]>();
  for (const evaluation of evaluations) {
    const evalId = evaluation.id;
    if (typeof evalId !== "string" || evalId.length === 0) {
      throw new RatingsLoadError("evaluations.jsonl 存在缺少 id 的记录");
    }
    evalsById.set(evalId, evaluation);

    const teacherKeys = evaluation.teacher_keys;
    if (Array.isArray(teacherKeys)) {
      for (const teacherKey of teacherKeys) {
        if (typeof teacherKey === "string" && teacherKey.length > 0) {
          appendToIndex(evalsByTeacherKey, teacherKey, evaluation);
        }
      }
    }

    let courseKey = evaluation.course_name_norm;
    if (typeof courseKey !== "string" || courseKey.length === 0) {
      courseKey = evaluation.course_name;
    }
    if (typeof courseKey === "string" && courseKey.length > 0) {
      appendToIndex(evalsByCourseKey, courseKey, evaluation);
    }
  }

  return {
    teachers_by_key: teachersByKey,
    teachers_by_name: teachersByName,
    courses_by_key: coursesByKey,
    evals_by_id: evalsById,
    evals_by_teacher_key: evalsByTeacherKey,
    evals_by_course_key: evalsByCourseKey,
  };
}

/** 校验并加载数据目录；任一步失败抛 `RatingsLoadError`。 */
export async function loadFromDir(dataDir: string): Promise<RatingsData> {
  if (!(await isDirectory(dataDir))) {
    throw new RatingsLoadError(`评价数据目录不存在：${dataDir}`);
  }

  const manifest = await readManifest(dataDir);
  const fileInfo = manifest.files as JsonObject;
  const rawCounts = manifest.counts as JsonObject;

  const rowsByFile = new Map<string, JsonObject[]>();
  for (const [filename, countKey] of Object.entries(JSONL_FILES)) {
    const path = join(dataDir, filename);
    if (!(await isFile(path))) {
      throw new RatingsLoadError(`缺少 ${filename}`);
    }

    const info = fileInfo[filename] as JsonObject;
    const expectedSha = info.sha256 as string;
    const actualSha = await sha256File(path);
    if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
      throw new RatingsLoadError(`${filename} sha256 校验失败`);
    }

    const rows = await readJsonl(path, filename);
    const expectedRows = info.rows as number;
    if (rows.length !== expectedRows) {
      throw new RatingsLoadError(
        `${filename} 行数不一致：manifest ${expectedRows}，实际 ${rows.length}`,
      );
    }
    const expectedCount = rawCounts[countKey] as number;
    if (rows.length !== expectedCount) {
      throw new RatingsLoadError(
        `${filename} 行数与 counts.${countKey} 不一致：` +
          `${rows.length} != ${expectedCount}`,
      );
    }
    rowsByFile.set(filename, rows);
  }

  const teachers = rowsByFile.get("teachers.jsonl") ?? [];
  const courses = rowsByFile.get("courses.jsonl") ?? [];
  const evaluations = rowsByFile.get("evaluations.jsonl") ?? [];
  const index = buildIndex(teachers, courses, evaluations);

  const counts: RatingsCounts = {
    teachers: rawCounts.teachers as number,
    courses: rawCounts.courses as number,
    evaluations: rawCounts.evaluations as number,
  };

  const generatedAt = stringOrEmpty(manifest.generated_at);
  const source = stringOrEmpty(manifest.source);

  return {
    manifest,
    schema_version: manifest.schema_version as number,
    generated_at: generatedAt,
    source,
    counts,
    teachers,
    courses,
    ...index,
  };
}
