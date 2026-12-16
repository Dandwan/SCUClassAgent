/**
 * 选课课程到评价库教师/课程档案的匹配。
 *
 * 严格按原 Python `ratings/matcher.py`（提案第 6 节）实现：
 *
 * 1. 归一化课名 `normCourseName`；
 * 2. 拆分并归一化教师名，过滤占位名（外聘N 等）；
 * 3. 教务院系简称经 `CACHE_DEPT_TO_STD` 映射为标准学院；
 * 4. 教师匹配：`姓名|学院` 精确 → 同名档案唯一采用 → 同名多档优先同学院，
 *    否则取评价数最多；
 * 5. 课程匹配：归一化课名精确 → 去 `体育-\\d+` 前缀 → 教师课程列表
 *    归一化相等 / 互相包含（长度差受限）→ 教师匹配后 difflib 相似度 ≥ 0.9。
 *
 * 不引入去掉所有括号等高风险规则，避免误配。数据未启用时由调用方传入 `null`，
 * 本模块不读磁盘、不访问网络。
 */

import {
  asString,
  isPlainObject,
  listLength,
  type JsonObject,
  type RatingsData,
} from "./loader.js";
import {
  CACHE_DEPT_TO_STD,
  normCourseName,
  normalizeName,
  splitTeachers,
} from "./normalize.js";

// 占位教师名（不进入评价档案）。与 build_profiles.py 的 PLACEHOLDER_RE 一致。
const PLACEHOLDER_RE = /^(外聘|兼职|待定|教室申请|无教师)/;

// 课程名为 `体育-2篮球` 形式时，去掉前缀后的部分才是评价库课名。
const SPORTS_PREFIX_RE = /^体育-\d+/;

// 互相包含匹配允许的最大长度差；超过视为不同课程，避免「大学英语-2」误配。
const CONTAIN_MAX_LEN_DIFF = 4;

// 教师匹配成功后的模糊相似度下限。
const FUZZY_MIN_RATIO = 0.9;

// 教师匹配方法。
export const TEACHER_METHOD_EXACT = "exact";
export const TEACHER_METHOD_NAME = "name";

// 课程匹配方法。
export const COURSE_METHOD_EXACT = "exact";
export const COURSE_METHOD_STRIP = "strip";
export const COURSE_METHOD_TEACHER_EXACT = "teacher-exact";
export const COURSE_METHOD_TEACHER_CONTAIN = "teacher-contain";
export const COURSE_METHOD_FUZZY = "fuzzy";

export class MatchResult {
  readonly teacher: JsonObject | null;
  readonly teacher_method: string | null;
  readonly course: JsonObject | null;
  readonly course_method: string | null;

  constructor(
    teacher: JsonObject | null,
    teacherMethod: string | null,
    course: JsonObject | null,
    courseMethod: string | null,
  ) {
    this.teacher = teacher;
    this.teacher_method = teacherMethod;
    this.course = course;
    this.course_method = courseMethod;
  }

  get matched(): boolean {
    return this.teacher !== null || this.course !== null;
  }
}

/** 是否为占位教师名（外聘 / 兼职 / 待定 / 教室申请 / 无教师 开头）。 */
export function isPlaceholder(name: string): boolean {
  return PLACEHOLDER_RE.test(name);
}

/** 把教师串（字符串或列表）拆成去重后的归一化姓名，过滤占位名。 */
export function parseTeacherNames(raw: unknown): string[] {
  let raws: string[];
  if (typeof raw === "string") {
    raws = [raw];
  } else if (Array.isArray(raw)) {
    raws = raw.filter((item): item is string => typeof item === "string");
  } else {
    raws = [];
  }

  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of raws) {
    const { tokens } = splitTeachers(item);
    for (const token of tokens) {
      const name = normalizeName(token);
      if (!name || isPlaceholder(name) || seen.has(name)) {
        continue;
      }
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

function evaluationCount(profile: JsonObject): number {
  const stats = isPlainObject(profile.stats) ? profile.stats : {};
  const count = stats.evaluation_count;
  if (typeof count === "number" && Number.isInteger(count)) {
    return count;
  }
  return listLength(profile.evaluation_ids);
}

function standardCollege(department: unknown): string | null {
  if (typeof department !== "string") {
    return null;
  }
  const key = department.trim();
  if (!Object.prototype.hasOwnProperty.call(CACHE_DEPT_TO_STD, key)) {
    return null;
  }
  return CACHE_DEPT_TO_STD[key] ?? null;
}

/** 与 Python `max(key=(evaluation_count, key))` 等价：先比评价数，再比 key 字典序。 */
function greaterProfile(left: JsonObject, right: JsonObject): boolean {
  const leftCount = evaluationCount(left);
  const rightCount = evaluationCount(right);
  if (leftCount !== rightCount) {
    return leftCount > rightCount;
  }
  const leftKey = asString(left.key) ?? "";
  const rightKey = asString(right.key) ?? "";
  return leftKey > rightKey;
}

/** 匹配教师档案，返回 `[profile, method]`；无匹配返回 `[null, null]`。 */
export function matchTeacher(
  data: RatingsData,
  rawTeachers: unknown,
  department: unknown,
): [JsonObject | null, string | null] {
  const std = standardCollege(department);
  for (const name of parseTeacherNames(rawTeachers)) {
    if (std) {
      const profile = data.teachers_by_key.get(`${name}|${std}`);
      if (profile) {
        return [profile, TEACHER_METHOD_EXACT];
      }
    }

    const candidates = data.teachers_by_name.get(name) ?? [];
    if (candidates.length === 0) {
      continue;
    }
    if (candidates.length === 1) {
      return [candidates[0] ?? null, TEACHER_METHOD_NAME];
    }

    if (std) {
      const sameCollege = candidates.filter(
        (profile) => profile.college === std,
      );
      if (sameCollege.length > 0) {
        return [maxProfile(sameCollege), TEACHER_METHOD_NAME];
      }
    }

    return [maxProfile(candidates), TEACHER_METHOD_NAME];
  }
  return [null, null];
}

function maxProfile(profiles: JsonObject[]): JsonObject {
  let best = profiles[0] as JsonObject;
  for (const profile of profiles) {
    if (greaterProfile(profile, best)) {
      best = profile;
    }
  }
  return best;
}

/** 返回教师课程列表的 `[归一化课名, 课程档案或 null]`，按课名去重。 */
function teacherCourseEntries(
  data: RatingsData,
  teacher: JsonObject,
): Array<[string, JsonObject | null]> {
  const entries: Array<[string, JsonObject | null]> = [];
  const seen = new Set<string>();

  const courses = teacher.courses;
  if (Array.isArray(courses)) {
    for (const course of courses) {
      if (!isPlainObject(course)) {
        continue;
      }
      const name = course.name;
      if (typeof name !== "string" || name.length === 0) {
        continue;
      }
      const normalized = normCourseName(name);
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      entries.push([normalized, data.courses_by_key.get(normalized) ?? null]);
    }
  }

  if (entries.length > 0) {
    return entries;
  }

  // 兼容只有 course_ids、没有 courses 明细的档案：用课程档案反查课名。
  const courseIds = new Set<string>();
  if (Array.isArray(teacher.course_ids)) {
    for (const id of teacher.course_ids) {
      if (typeof id === "string") {
        courseIds.add(id);
      }
    }
  }
  if (courseIds.size === 0) {
    return entries;
  }

  for (const profile of data.courses_by_key.values()) {
    const ids = Array.isArray(profile.course_ids) ? profile.course_ids : [];
    const intersects = ids.some(
      (id) => typeof id === "string" && courseIds.has(id),
    );
    if (!intersects) {
      continue;
    }
    const key = profile.key;
    if (typeof key === "string" && !seen.has(key)) {
      seen.add(key);
      entries.push([key, profile]);
    }
  }
  return entries;
}

function containMatch(left: string, right: string): boolean {
  if (left === right) {
    return false;
  }
  if (left.includes(right) || right.includes(left)) {
    return Math.abs(left.length - right.length) <= CONTAIN_MAX_LEN_DIFF;
  }
  return false;
}

// ── difflib.SequenceMatcher.ratio() 的等价实现 ─────────────────

interface MatchBlock {
  i: number;
  j: number;
  k: number;
}

function findLongestMatch(
  a: string,
  b: string,
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
): MatchBlock {
  const b2j = new Map<string, number[]>();
  for (let j = blo; j < bhi; j += 1) {
    const char = b[j] as string;
    const indexes = b2j.get(char);
    if (indexes) {
      indexes.push(j);
    } else {
      b2j.set(char, [j]);
    }
  }

  let besti = alo;
  let bestj = blo;
  let bestsize = 0;
  let j2len = new Map<number, number>();

  for (let i = alo; i < ahi; i += 1) {
    const newj2len = new Map<number, number>();
    const indexes = b2j.get(a[i] as string) ?? [];
    for (const j of indexes) {
      if (j < blo) {
        continue;
      }
      if (j >= bhi) {
        break;
      }
      const k = (j2len.get(j - 1) ?? 0) + 1;
      newj2len.set(j, k);
      if (k > bestsize) {
        besti = i - k + 1;
        bestj = j - k + 1;
        bestsize = k;
      }
    }
    j2len = newj2len;
  }

  // Python 在无 junk 时仍会向左右扩展已找到的匹配块。
  while (
    besti > alo &&
    bestj > blo &&
    a[besti - 1] === b[bestj - 1]
  ) {
    besti -= 1;
    bestj -= 1;
    bestsize += 1;
  }
  while (
    besti + bestsize < ahi &&
    bestj + bestsize < bhi &&
    a[besti + bestsize] === b[bestj + bestsize]
  ) {
    bestsize += 1;
  }

  return { i: besti, j: bestj, k: bestsize };
}

/** 等价于 Python `difflib.SequenceMatcher(None, a, b).ratio()`。 */
export function sequenceRatio(a: string, b: string): number {
  const queue: Array<[number, number, number, number]> = [
    [0, a.length, 0, b.length],
  ];
  const blocks: MatchBlock[] = [];

  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop() as [
      number,
      number,
      number,
      number,
    ];
    const match = findLongestMatch(a, b, alo, ahi, blo, bhi);
    if (match.k > 0) {
      blocks.push(match);
      if (alo < match.i && blo < match.j) {
        queue.push([alo, match.i, blo, match.j]);
      }
      if (match.i + match.k < ahi && match.j + match.k < bhi) {
        queue.push([
          match.i + match.k,
          ahi,
          match.j + match.k,
          bhi,
        ]);
      }
    }
  }

  blocks.sort((left, right) => left.i - right.i || left.j - right.j);
  let matches = 0;
  for (const block of blocks) {
    matches += block.k;
  }
  const total = a.length + b.length;
  return total === 0 ? 1 : (2 * matches) / total;
}

/** 匹配课程档案，返回 `[profile, method]`；无匹配返回 `[null, null]`。 */
export function matchCourse(
  data: RatingsData,
  courseName: unknown,
  teacher: JsonObject | null,
): [JsonObject | null, string | null] {
  if (typeof courseName !== "string") {
    return [null, null];
  }
  const normalized = normCourseName(courseName);
  if (!normalized) {
    return [null, null];
  }

  const exact = data.courses_by_key.get(normalized);
  if (exact) {
    return [exact, COURSE_METHOD_EXACT];
  }

  const stripped = normalized.replace(SPORTS_PREFIX_RE, "");
  if (stripped !== normalized) {
    const profile = data.courses_by_key.get(stripped);
    if (profile) {
      return [profile, COURSE_METHOD_STRIP];
    }
  }

  if (teacher === null) {
    return [null, null];
  }

  const entries = teacherCourseEntries(data, teacher);

  for (const [name, candidate] of entries) {
    if (name === normalized && candidate !== null) {
      return [candidate, COURSE_METHOD_TEACHER_EXACT];
    }
  }

  for (const [name, candidate] of entries) {
    if (candidate !== null && containMatch(normalized, name)) {
      return [candidate, COURSE_METHOD_TEACHER_CONTAIN];
    }
  }

  let bestRatio = 0;
  let best: JsonObject | null = null;
  for (const [name, candidate] of entries) {
    if (candidate === null) {
      continue;
    }
    const ratio = sequenceRatio(normalized, name);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = candidate;
    }
  }
  if (best !== null && bestRatio >= FUZZY_MIN_RATIO) {
    return [best, COURSE_METHOD_FUZZY];
  }

  return [null, null];
}

/** 匹配单条选课课程；`data` 为 `null`（未启用/无数据）时返回空结果。 */
export function resolve(
  data: RatingsData | null,
  courseName: string,
  teacher: string,
  department = "",
): MatchResult {
  if (data === null) {
    return new MatchResult(null, null, null, null);
  }

  const [teacherProfile, teacherMethod] = matchTeacher(
    data,
    teacher,
    department,
  );
  const [courseProfile, courseMethod] = matchCourse(
    data,
    courseName,
    teacherProfile,
  );
  return new MatchResult(
    teacherProfile,
    teacherMethod,
    courseProfile,
    courseMethod,
  );
}
