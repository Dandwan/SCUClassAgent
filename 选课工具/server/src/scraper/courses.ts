/**
 * 可选课程爬取器（对齐原 Python `scraper/courses.py`）。
 *
 * 使用已登录教务会话获取本学期可选课程，支持 4 种模式：
 * free（自由选课）、plan（方案选课）、depart（系任选课）、school（校任选课）。
 * 各模式 POST form 获取 JSON，字段映射逐项对齐 Python 版；HTML 兜底解析
 * （`sjdd` 教学时间）用纯正则完成。
 *
 * 缓存策略与旧版一致：
 * - 进程内按（客户端, 模式）缓存 `CACHE_TTL` 秒（默认 5 分钟）；
 * - 磁盘缓存由 `CourseCache` 负责（默认 3 天），目录在用户 cache 下。
 *
 * 任务 018：网络抓取课程列表后，若人数记录缺失/超过 `ENROLLMENT_STALE_SECONDS`
 * 则以可配置并发（默认 8）刷新全部 `enrolled` 并写回缓存；刷新失败跳过且不阻断列表。
 *
 * 解析单门失败只跳过该门，不中断整体；请求失败向上抛出，由路由转 502。
 */

import { decodeBuffer } from "../lib/text.js";
import { upstreamError } from "../lib/errors.js";
import { settings } from "../config.js";
import { courseCache, type CourseCache } from "../cache/cacheManager.js";
import {
  courseInfoSchema,
  type CourseInfo,
  type TimeSlot,
} from "../models/schemas.js";
import type { HttpResponse } from "../lib/http.js";

export type CourseMode = "free" | "plan" | "depart" | "school";

export interface ScraperFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  followRedirects?: boolean;
  maxRedirects?: number;
  signal?: AbortSignal;
}

/** 爬虫所需的最小客户端接口；`JwSessionClient` 结构上可直接使用。 */
export interface ScraperClient {
  fetch(target: string, options?: ScraperFetchOptions): Promise<HttpResponse>;
}

export interface CourseScraperFilters {
  fajhh?: string;
  searchtj?: string;
  kclbdm?: string;
  kclbdm2?: string;
  xq?: string;
  jc?: string;
  kch?: string;
  kcm?: string;
  kxh?: string;
  kzh?: string;
  jhxn?: string;
  kcsxdm?: string;
  xqh?: string;
  keyword?: string;
  teacher?: string;
  campus?: string;
  department?: string;
  course_category?: string;
  my_major?: string;
}

export interface FetchAvailableCoursesOptions {
  mode?: string;
  forceRefresh?: boolean;
  filters?: CourseScraperFilters;
  cache?: CourseCache;
  baseUrl?: string;
  now?: () => number;
  /**
   * 网络抓取课程列表后是否刷新全部课程的已选人数（默认 `true`）。
   * 缓存命中时不触发刷新；`ensureCachedPlanCode` 等仅需学期/专业的路径可关闭。
   */
  refreshEnrollments?: boolean;
}

export interface EnrollmentFetchOptions {
  baseUrl?: string;
}

export interface EnsurePlanCodeOptions {
  baseUrl?: string;
  now?: () => number;
}

// ── 专业限制解析 ─────────────────────────────────────────────

const MAJOR_SEPARATOR = /(?![^（(]*[）)])[，,、；;/]/;
const INCLUSIVE_PATTERNS: readonly RegExp[] = [
  /允许院系专业[：:\s]+(.+?)(?:允许|$)/s,
  /(?<!不)(?:限制专业|面向专业|只面向|仅面向|仅限|招生面向|面向)[：:\s]*(.+)/s,
  /允许修读方案[：:\s]+(.+?)(?:允许|$)/s,
  /仅(?:限|面向)[：:\s]*(.+)/s,
  /(?:限|只限|限于)[：:\s]*(.+)/s,
];
const EXCLUSIVE_PATTERNS: readonly RegExp[] = [
  /(?:不面向专业|不面向)[：:\s]+(.+?)(?:允许|$)/s,
  /(?:除|排除|不含|不含专业|非)[：:\s]+(.+?)(?:允许|$)/s,
];
const UNRESTRICTED_KEYWORDS = ["全校", "不限", "无限制", "全部专业", "无"];

/** 清理专业名称：去年级前缀、开课/选课后缀与多余标点。 */
export function cleanMajorName(name: string): string {
  let cleaned = name.trim().replace(/[。；;，,.]+$/u, "").trim();
  cleaned = cleaned.replace(/^\d{4}级/u, "").trim();
  cleaned = cleaned
    .replace(
      /(?:学生选课|学生开设|学生开课|学生修读|学生选|班开课|开课|选课|修读|专?项|学生|培养方案|教学计划|实验班)$/u,
      "",
    )
    .trim();
  cleaned = cleaned
    .replace(/(?:服$|运动$|运$|专科设$|微$|配$|选$|的$|的学$|的)$/u, "")
    .trim();
  cleaned = cleaned.replace(/^[一-鿿]{2,5}(?:高水平|专项)?运动?$/u, "").trim();
  if (cleaned === "本学院" || cleaned === "本院" || cleaned === "本专业") {
    return "";
  }
  cleaned = cleaned.replace(/^\d{4}级/u, "").trim();
  if (!cleaned || /^[（(）)\s]+$/u.test(cleaned)) {
    return "";
  }
  return cleaned;
}

/** 判断是否为有效院系/专业名称。 */
export function isValidMajorName(name: string): boolean {
  const skipKeywords = new Set([
    "主修",
    "辅修",
    "允许",
    "限制",
    "专业",
    "院系",
    "性别",
    "年级",
    "修读",
    "类型",
    "培养方案",
    "教学计划",
    "开课",
    "选课",
    "学生",
  ]);
  if (!name || name.length < 2) {
    return false;
  }
  if (skipKeywords.has(name)) {
    return false;
  }
  if (/^[\d\s、，,；;.。\n\r\t]+$/u.test(name)) {
    return false;
  }
  const noisePrefixes = ["仅供", "允许", "排除", "拔尖", "该课程", "非", "限"];
  if (noisePrefixes.some((prefix) => name.startsWith(prefix))) {
    return false;
  }
  if (name.startsWith("高考语种") || name.startsWith("限高考")) {
    return false;
  }
  if (
    name.length < 4 &&
    (name.includes("微") ||
      name.includes("●") ||
      name.includes("(") ||
      name.includes("（"))
  ) {
    return false;
  }
  return true;
}

function splitMajors(text: string): string[] {
  if (!text) {
    return [];
  }
  let cleaned = text
    .replace(/^(?:[：:、\s]*专业[：:、\s]*|培养方案|教学计划)/u, "")
    .trim();

  let parts = cleaned.split(MAJOR_SEPARATOR);
  if (parts.length === 1 && /\s/u.test(parts[0] ?? "")) {
    parts = (parts[0] ?? "")
      .split(/\s+/u)
      .map((part) => part.trim())
      .filter((part) => part !== "");
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of parts) {
    const name = cleanMajorName(raw);
    if (isValidMajorName(name) && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

function splitClauses(restriction: string): string[] {
  return restriction
    .split(/[；;]/u)
    .map((clause) => clause.trim())
    .filter((clause) => clause !== "");
}

function parseSingleClause(clause: string): [string[], string[]] {
  if (UNRESTRICTED_KEYWORDS.some((keyword) => clause.includes(keyword))) {
    return [["__ALL__"], []];
  }
  for (const pattern of INCLUSIVE_PATTERNS) {
    const match = pattern.exec(clause);
    if (match) {
      return [splitMajors(match[1] ?? ""), []];
    }
  }
  for (const pattern of EXCLUSIVE_PATTERNS) {
    const match = pattern.exec(clause);
    if (match) {
      return [[], splitMajors(match[1] ?? "")];
    }
  }
  if (clause.includes("专业")) {
    const generic = /(?:专业|面向)?[：:\s]*([一-鿿]{2,10}(?:[，,、\s][一-鿿]{2,10}){0,10})/u.exec(
      clause,
    );
    if (generic) {
      return [splitMajors(generic[1] ?? ""), []];
    }
  }
  return [[], []];
}

/**
 * 解析选课限制文本（`xkxzsm`），返回 [包含专业列表, 排除专业列表]。
 * 任一子句含"全校/不限"时整体视为无限制。
 */
export function parseRestriction(restriction: string): [string[], string[]] {
  if (!restriction) {
    return [[], []];
  }
  const clauses = splitClauses(restriction);
  const allIncluded: string[] = [];
  const allExcluded: string[] = [];
  let hasAllFlag = false;

  for (const clause of clauses) {
    const [included, excluded] = parseSingleClause(clause);
    if (included.includes("__ALL__")) {
      hasAllFlag = true;
    }
    for (const item of included) {
      if (item !== "__ALL__") {
        allIncluded.push(item);
      }
    }
    allExcluded.push(...excluded);
  }

  return hasAllFlag ? [[], []] : [allIncluded, allExcluded];
}

function matchesMajor(major: string, name: string): boolean {
  if (major.includes(name) || name.includes(major)) {
    return true;
  }
  const majorBigrams = new Set<string>();
  for (let i = 0; i < major.length - 1; i += 1) {
    majorBigrams.add(major.slice(i, i + 2));
  }
  for (let i = 0; i < name.length - 1; i += 1) {
    if (majorBigrams.has(name.slice(i, i + 2))) {
      return true;
    }
  }
  return false;
}

function stripMajorSuffix(name: string): string {
  for (const suffix of ["学院", "大学", "系"]) {
    if (name.endsWith(suffix) && name.length > suffix.length) {
      return name.slice(0, -suffix.length);
    }
  }
  return name;
}

/** 判断某专业是否有资格选该课程（仅基于限制文本）。 */
export function isMajorEligible(major: string, restriction: string): boolean {
  if (!restriction || !major) {
    return true;
  }
  const normalizedMajor = stripMajorSuffix(major);
  const [included, excluded] = parseRestriction(restriction);
  if (included.length === 0 && excluded.length === 0) {
    return true;
  }
  if (included.length > 0) {
    if (!included.some((item) => matchesMajor(normalizedMajor, item))) {
      return false;
    }
  }
  if (excluded.length > 0) {
    if (excluded.some((item) => matchesMajor(normalizedMajor, item))) {
      return false;
    }
  }
  return true;
}

/** 从课程列表中提取所有唯一专业名称（排序）。 */
export function extractMajorsFromCourses(
  courses: readonly CourseInfo[],
): string[] {
  const allMajors = new Set<string>();
  for (const course of courses) {
    if (!course.restriction) {
      continue;
    }
    const [included, excluded] = parseRestriction(course.restriction);
    for (const major of [...included, ...excluded]) {
      if (major) {
        allMajors.add(major);
      }
    }
  }
  return [...allMajors].sort();
}

// ── 各模式 API 配置 ─────────────────────────────────────────

const COURSE_API_CONFIG: Record<
  CourseMode,
  { url: string; params: readonly string[] }
> = {
  free: {
    url: "/student/courseSelect/freeCourse/courseList",
    params: ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
  },
  plan: {
    url: "/student/courseSelect/planCourse/courseList",
    params: [
      "fajhh",
      "jhxn",
      "kcsxdm",
      "kch",
      "kcm",
      "kxh",
      "kclbdm",
      "kclbdm2",
      "kzh",
      "xqh",
      "xq",
      "jc",
    ],
  },
  depart: {
    url: "/student/courseSelect/departCourse/courseList",
    params: ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
  },
  school: {
    url: "/student/courseSelect/schoolCourse/courseList",
    params: ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
  },
};

const POST_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/x-www-form-urlencoded",
  "X-Requested-With": "XMLHttpRequest",
  Accept: "application/json, text/javascript, */*; q=0.01",
};

// ── 公共解析工具 ─────────────────────────────────────────────

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  星期一: 1,
  星期二: 2,
  星期三: 3,
  星期四: 4,
  星期五: 5,
  星期六: 6,
  星期日: 7,
  周一: 1,
  周二: 2,
  周三: 3,
  周四: 4,
  周五: 5,
  周六: 6,
  周日: 7,
};

/** 解析教师字符串：去末尾 `*`，按 `/`、`、` 拆分。 */
export function parseTeacher(text: unknown): string[] {
  if (!text) {
    return [];
  }
  return String(text)
    .replace(/\//gu, "、")
    .split("、")
    .map((part) => part.trim().replace(/\*+$/u, "").trim())
    .filter((part) => part !== "");
}

/** 解析教学时间文本兜底（`sjdd`）：星期X[Y-Z节] 等。 */
export function parseTeachingTime(raw: string): TimeSlot[] {
  if (!raw) {
    return [];
  }
  const slots: TimeSlot[] = [];

  const pattern1 =
    /(星期[一二三四五六日]|周[一二三四五六日]?[1-7]?)\[(\d+)-(\d+)节\]/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern1.exec(raw)) !== null) {
    const weekday = WEEKDAY_MAP[match[1] ?? ""] ?? 0;
    if (weekday) {
      const start = Number(match[2]);
      const end = Number(match[3]);
      slots.push({
        weekday,
        start_period: start,
        duration: end - start + 1,
      });
    }
  }

  if (slots.length === 0) {
    const pattern2 = /周([1-7])第(\d+)-(\d+)节/gu;
    while ((match = pattern2.exec(raw)) !== null) {
      slots.push({
        weekday: Number(match[1]),
        start_period: Number(match[2]),
        duration: Number(match[3]) - Number(match[2]) + 1,
      });
    }
  }

  if (slots.length === 0) {
    const pattern3 =
      /(?:星期|周)([一二三四五六日1-7])\s*(\d+)-(\d+)(?:节|节次)/gu;
    while ((match = pattern3.exec(raw)) !== null) {
      const wdText = match[1] ?? "";
      let weekday = WEEKDAY_MAP[`周${wdText}`] ?? 0;
      if (!weekday) {
        const parsed = Number(wdText);
        weekday = Number.isInteger(parsed) ? parsed : 0;
      }
      if (weekday) {
        slots.push({
          weekday,
          start_period: Number(match[2]),
          duration: Number(match[3]) - Number(match[2]) + 1,
        });
      }
    }
  }

  // 越界的时间段保留原值，由 `courseInfoSchema` / `scheduleCourseSchema`
  // 抛出校验错误，使整门课程解析失败（与 Python Pydantic 行为一致）。
  return slots;
}

/** 安全解析整数（`int(float(str(value)))`，失败返回 0）。 */
export function parseInteger(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    return 0;
  }
  const parsed = Number(String(value));
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

/**
 * 学分解析：空值按 0；非法值抛错，使整门课程解析失败
 * （对齐 Python `float(...)` 在 try 内抛异常的语义）。
 */
function parseCredit(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    return 0;
  }
  const parsed = Number(String(value));
  if (!Number.isFinite(parsed)) {
    throw new TypeError("invalid credit");
  }
  return parsed;
}

function textOrEmpty(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

function makeCourseInfo(
  data: Partial<CourseInfo> &
    Pick<CourseInfo, "course_code" | "seq_code" | "name">,
): CourseInfo {
  return courseInfoSchema.parse(data);
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

// ── 各模式 JSON → CourseInfo 解析 ────────────────────────────

/** 解析自由选课 JSON 条目。 */
export function parseFreeCourse(item: UnknownRecord): CourseInfo | null {
  try {
    const code = textOrEmpty(item.kch);
    const seq = textOrEmpty(item.kxh);
    const name = textOrEmpty(item.kcm);
    if (!code && !name) {
      return null;
    }

    const teachers = parseTeacher(item.skjs ?? "");
    const credit = parseCredit(item.xf);

    const building = textOrEmpty(item.jxlm);
    const room = textOrEmpty(item.jasm);
    const classroom = `${building} ${room}`.trim();

    let timeSlots: TimeSlot[] = [];
    const weekday = parseInteger(item.skxq);
    const startPeriod = parseInteger(item.skjc);
    const duration = parseInteger(item.cxjc);
    if (weekday && startPeriod) {
      timeSlots = [
        {
          weekday,
          start_period: startPeriod,
          duration: Math.max(duration, 1),
        },
      ];
    } else {
      timeSlots = parseTeachingTime(textOrEmpty(item.sjdd));
    }

    return makeCourseInfo({
      course_code: code,
      seq_code: seq,
      name,
      teachers,
      credit,
      exam_type: textOrEmpty(item.kslxmc),
      department: textOrEmpty(item.kkxsjc),
      department_code: textOrEmpty(item.kkxsh),
      course_category: textOrEmpty(item.kclbmc),
      course_category_code: textOrEmpty(item.kclbdm),
      course_category2: textOrEmpty(item.kclbmc2),
      course_category2_code: textOrEmpty(item.kclbdm2),
      selection_mode: textOrEmpty(item.xkmssm),
      restriction: textOrEmpty(item.xkxzsm),
      time_slots: timeSlots,
      campus: textOrEmpty(item.kkxqm),
      classroom,
      capacity: parseInteger(item.bkskrl),
      remaining: parseInteger(item.bkskyl),
      week_desc: textOrEmpty(item.zcsm),
    });
  } catch {
    return null;
  }
}

/** 解析方案选课 JSON 条目（`rwfalist[]`）。 */
export function parsePlanCourse(item: UnknownRecord): CourseInfo | null {
  try {
    const code = textOrEmpty(
      item.courseNum !== undefined ? item.courseNum : item.kch,
    );
    const seq = textOrEmpty(
      item.classNum !== undefined ? item.classNum : item.kxh,
    );
    const name = textOrEmpty(
      item.courseName !== undefined ? item.courseName : item.kcm,
    );
    if (!code && !name) {
      return null;
    }

    const teachers = parseTeacher(
      item.teacherName !== undefined ? item.teacherName : (item.skjs ?? ""),
    );
    const credit = parseCredit(
      item.credit !== undefined ? item.credit : item.xf,
    );

    const building = textOrEmpty(
      item.teachingBuildingName !== undefined
        ? item.teachingBuildingName
        : item.jxlm,
    );
    const room = textOrEmpty(
      item.classroomName !== undefined ? item.classroomName : item.jasm,
    );
    const classroom = `${building} ${room}`.trim();

    const timeSlots: TimeSlot[] = [];
    const weekNum = parseInteger(item.weekNum);
    const startNum = parseInteger(item.courseStartNum);
    const duration = parseInteger(
      item.continuingSession !== undefined ? item.continuingSession : 1,
    );
    if (weekNum && startNum) {
      timeSlots.push({
        weekday: weekNum,
        start_period: startNum,
        duration: Math.max(duration, 1),
      });
    }

    return makeCourseInfo({
      course_code: code,
      seq_code: seq,
      name,
      teachers,
      credit,
      exam_type: textOrEmpty(
        item.examTypeName !== undefined ? item.examTypeName : item.kslxmc,
      ),
      department: textOrEmpty(
        item.departmentName !== undefined
          ? item.departmentName
          : item.kkxsjc,
      ),
      course_category: textOrEmpty(
        item.courseCategoryName !== undefined
          ? item.courseCategoryName
          : item.kclbmc,
      ),
      time_slots: timeSlots,
      campus: textOrEmpty(
        item.campusName !== undefined ? item.campusName : item.kkxqm,
      ),
      classroom,
      capacity: parseInteger(item.bkskrl),
      remaining: parseInteger(
        item.planRemaining !== undefined ? item.planRemaining : item.bkskyl,
      ),
      week_desc: textOrEmpty(item.weekDescription),
    });
  } catch {
    return null;
  }
}

/** 合并同一 `(course_code, seq_code)` 的多时间段记录。 */
export function mergeMultiSlotCourses(
  courses: readonly CourseInfo[],
): CourseInfo[] {
  if (courses.length === 0) {
    return [];
  }

  const groups = new Map<string, CourseInfo[]>();
  for (const course of courses) {
    const key = `${course.course_code}\u0000${course.seq_code}`;
    const group = groups.get(key);
    if (group) {
      group.push(course);
    } else {
      groups.set(key, [course]);
    }
  }

  const result: CourseInfo[] = [];
  for (const entries of groups.values()) {
    if (entries.length === 1) {
      result.push(entries[0]!);
      continue;
    }

    const base = entries[0]!;
    const seenSlots = new Set<string>();
    const mergedSlots: TimeSlot[] = [];
    for (const slot of base.time_slots) {
      const key = `${slot.weekday}-${slot.start_period}-${slot.duration}`;
      if (!seenSlots.has(key)) {
        seenSlots.add(key);
        mergedSlots.push(slot);
      }
    }

    const classrooms: string[] = [];
    if (base.classroom) {
      classrooms.push(base.classroom);
    }

    for (const entry of entries.slice(1)) {
      for (const slot of entry.time_slots) {
        const key = `${slot.weekday}-${slot.start_period}-${slot.duration}`;
        if (!seenSlots.has(key)) {
          seenSlots.add(key);
          mergedSlots.push(slot);
        }
      }
      if (entry.classroom && !classrooms.includes(entry.classroom)) {
        classrooms.push(entry.classroom);
      }
    }

    mergedSlots.sort(
      (a, b) => a.weekday - b.weekday || a.start_period - b.start_period,
    );

    result.push({
      ...base,
      time_slots: mergedSlots,
      classroom:
        classrooms.length > 0 ? classrooms.join("、") : base.classroom,
    });
  }

  return result;
}

function parseResponseItems(
  mode: CourseMode,
  raw: unknown,
): { items: UnknownRecord[]; planCode: string } {
  const data = asRecord(raw) ?? {};
  let rawItems: unknown[] = [];
  if (mode === "free") {
    rawItems = Array.isArray(data.rwRxkZlList) ? data.rwRxkZlList : [];
  } else if (mode === "plan") {
    rawItems = Array.isArray(data.rwfalist) ? data.rwfalist : [];
  } else {
    const source = Array.isArray(data.rwXirxkZlList)
      ? data.rwXirxkZlList
      : Array.isArray(data.rwRxkZlList)
        ? data.rwRxkZlList
        : [];
    rawItems = source;
  }

  const items: UnknownRecord[] = [];
  let planCode = "";
  for (const item of rawItems) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    items.push(record);
    if (!planCode) {
      planCode = textOrEmpty(record.zxjxjhh);
    }
  }
  return { items, planCode };
}

/** 解析指定模式的 courseList 响应为课程列表（导出便于夹具测试）。 */
export function parseCourseListResponse(
  mode: string,
  raw: unknown,
): CourseInfo[] {
  const normalized = normalizeMode(mode);
  const { items, planCode } = parseResponseItems(normalized, raw);
  if (planCode) {
    cachedPlanCode = planCode;
  }

  const parser =
    normalized === "plan" ? parsePlanCourse : parseFreeCourse;
  const parsed: CourseInfo[] = [];
  for (const item of items) {
    const course = parser(item);
    if (course) {
      parsed.push(course);
    }
  }
  return mergeMultiSlotCourses(parsed);
}

// ── 本地二次过滤 ─────────────────────────────────────────────

/** 对教务 API 不支持的原生参数做本地过滤。 */
export function applyLocalFilters(
  courses: readonly CourseInfo[],
  filters: CourseScraperFilters,
): CourseInfo[] {
  let result: CourseInfo[] = [...courses];

  const keyword = filters.keyword;
  if (keyword) {
    const kw = String(keyword).toLowerCase();
    const filtered: CourseInfo[] = [];
    for (const course of result) {
      const matched: string[] = [];
      if (course.name.toLowerCase().includes(kw)) {
        matched.push("name");
      }
      if (course.course_code.toLowerCase().includes(kw)) {
        matched.push("course_code");
      }
      if (course.teachers.some((teacher) => teacher.toLowerCase().includes(kw))) {
        matched.push("teachers");
      }
      if (matched.length > 0) {
        filtered.push({ ...course, matched_fields: matched });
      }
    }
    result = filtered;
  }

  const teacher = filters.teacher;
  if (teacher) {
    const tc = String(teacher).toLowerCase();
    result = result.filter((course) =>
      course.teachers.some((name) => name.toLowerCase().includes(tc)),
    );
  }

  const campus = filters.campus;
  if (campus) {
    const cp = String(campus).toLowerCase();
    result = result.filter((course) => course.campus.toLowerCase().includes(cp));
  }

  const department = filters.department;
  if (department) {
    const dp = String(department).toLowerCase();
    result = result.filter(
      (course) =>
        course.department.toLowerCase().includes(dp) ||
        course.department_code.toLowerCase().includes(dp),
    );
  }

  const courseCategory = filters.course_category;
  if (courseCategory) {
    const cc = String(courseCategory).toLowerCase();
    result = result.filter(
      (course) =>
        course.course_category.toLowerCase().includes(cc) ||
        course.course_category_code.toLowerCase().includes(cc) ||
        course.course_category2.toLowerCase().includes(cc) ||
        course.course_category2_code.toLowerCase().includes(cc),
    );
  }

  const myMajor = filters.my_major;
  if (myMajor) {
    const major = String(myMajor).trim();
    result = result.filter((course) =>
      isMajorEligible(major, course.restriction),
    );
  }

  return result;
}

// ── 缓存与主入口 ─────────────────────────────────────────────

interface MemoryCacheEntry {
  timestamp: number;
  courses: CourseInfo[];
}

let memoryCache = new WeakMap<ScraperClient, Map<CourseMode, MemoryCacheEntry>>();
let cachedPlanCode = "";
/** 学期推断单飞：并发调用共享同一次获取，避免重复抓取课程列表。 */
let planCodeInFlight: Promise<string> | null = null;
/** 读取磁盘缓存中持久化学期的模式顺序。 */
const PLAN_CODE_MODES: readonly CourseMode[] = [
  "free",
  "plan",
  "depart",
  "school",
];

function normalizeMode(mode: string): CourseMode {
  return mode === "plan" || mode === "depart" || mode === "school"
    ? mode
    : "free";
}

function memoryCacheFor(client: ScraperClient): Map<CourseMode, MemoryCacheEntry> {
  let cache = memoryCache.get(client);
  if (!cache) {
    cache = new Map();
    memoryCache.set(client, cache);
  }
  return cache;
}

/** 重置进程内缓存与 planCode（仅测试用）。 */
export function resetCourseScraperState(): void {
  memoryCache = new WeakMap();
  cachedPlanCode = "";
  planCodeInFlight = null;
}

/** 获取缓存的 planCode（最近一次 courseList 响应的 `zxjxjhh`）。 */
export function getCachedPlanCode(): string {
  return cachedPlanCode || settings.planCode;
}

/** 设置内存中的 planCode（与 `getCachedPlanCode` 配套）。 */
export function setCachedPlanCode(value: string): void {
  cachedPlanCode = value;
}

function responseText(response: HttpResponse): string {
  return decodeBuffer(response.body, response.headers["content-type"]);
}

/**
 * 获取可选课程列表。
 *
 * 未知模式回退 free；缓存命中直接返回（统一合并多时间段），
 * 未命中时调用教务 API 并写入内存与磁盘缓存，最后应用本地过滤。
 */
export async function fetchAvailableCourses(
  client: ScraperClient,
  options: FetchAvailableCoursesOptions = {},
): Promise<CourseInfo[]> {
  const mode = normalizeMode(options.mode ?? "free");
  const forceRefresh = options.forceRefresh ?? false;
  const filters = options.filters ?? {};
  const cache = options.cache ?? courseCache;
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const now = options.now ?? Date.now;
  const shouldRefreshEnrollments = options.refreshEnrollments !== false;

  let rawCourses: CourseInfo[] | null = null;
  let fetchedPlanCode = "";
  let fromNetwork = false;
  if (!forceRefresh) {
    // 1) 磁盘缓存（跨进程，3 天）
    rawCourses = await cache.get(mode);
    // 2) 内存缓存（进程内，CACHE_TTL 秒）
    if (rawCourses === null) {
      const entry = memoryCacheFor(client).get(mode);
      if (entry && now() / 1000 - entry.timestamp < settings.cacheTtl) {
        rawCourses = entry.courses;
      }
    }
  }

  if (rawCourses !== null) {
    rawCourses = mergeMultiSlotCourses(rawCourses);
    // 内存未记录学期时，从磁盘缓存恢复（任务 016：重启后仍需正确学期）。
    if (!cachedPlanCode) {
      const storedPlanCode = await cache.getPlanCode(mode);
      if (storedPlanCode) {
        cachedPlanCode = storedPlanCode;
      }
    }
  }

  if (rawCourses === null) {
    fromNetwork = true;
    const config = COURSE_API_CONFIG[mode];
    const url = `${baseUrl}${config.url}`;

    const postData = new URLSearchParams();
    for (const param of config.params) {
      const value = (filters as Record<string, unknown>)[param];
      if (value !== undefined && value !== null) {
        postData.set(param, String(value));
      }
    }
    if (!postData.has("fajhh")) {
      postData.set("fajhh", filters.fajhh ?? "");
    }
    for (const param of ["xq", "jc"]) {
      if (config.params.includes(param) && !postData.has(param)) {
        postData.set(param, "0");
      }
    }

    let response: HttpResponse;
    try {
      response = await client.fetch(url, {
        method: "POST",
        headers: { ...POST_HEADERS },
        body: postData.toString(),
      });
    } catch (error) {
      throw upstreamError("课程数据获取失败，教务系统暂时无法访问", undefined, error);
    }
    if (response.statusCode >= 400) {
      throw upstreamError("课程数据获取失败，教务系统暂时无法访问", {
        statusCode: response.statusCode,
      });
    }

    let rawData: unknown;
    try {
      rawData = JSON.parse(responseText(response));
    } catch (error) {
      throw upstreamError("课程数据获取失败，教务系统返回非法 JSON", undefined, error);
    }

    const { items, planCode } = parseResponseItems(mode, rawData);
    if (planCode) {
      cachedPlanCode = planCode;
    }
    fetchedPlanCode = planCode;

    const parser = mode === "plan" ? parsePlanCourse : parseFreeCourse;
    const parsed: CourseInfo[] = [];
    for (const item of items) {
      const course = parser(item);
      if (course) {
        parsed.push(course);
      }
    }
    rawCourses = mergeMultiSlotCourses(parsed);

    memoryCacheFor(client).set(mode, {
      timestamp: now() / 1000,
      courses: rawCourses,
    });
    await cache.set(mode, rawCourses, planCode);
  }

  // 网络抓取（全量/强制刷新）后若人数新鲜度未知或过期，并发刷新全部人数并写缓存。
  // 缓存命中时不刷新；刷新失败仅降级为旧值/0，不阻断课程列表返回。
  if (fromNetwork && shouldRefreshEnrollments) {
    try {
      const stale = await cache.isEnrollmentStale(
        mode,
        settings.enrollmentStaleSeconds,
      );
      if (stale) {
        const result = await refreshEnrollments(client, rawCourses, {
          concurrency: settings.enrollmentRefreshConcurrency,
          planCode: fetchedPlanCode || getCachedPlanCode(),
          baseUrl,
        });
        if (result.updated > 0) {
          const updatedAt = now();
          memoryCacheFor(client).set(mode, {
            timestamp: updatedAt / 1000,
            courses: rawCourses,
          });
          await cache.set(mode, rawCourses, fetchedPlanCode, updatedAt);
        }
      }
    } catch {
      // 人数刷新失败不得让课程列表请求失败（任务 018）。
    }
  }

  return applyLocalFilters(rawCourses, filters);
}

/**
 * 确保进程内持有当前学期。
 *
 * 顺序：内存 `cachedPlanCode` → 各模式磁盘缓存的 `planCode` → 强制抓取一次
 * `free` 课程列表以读取响应中的 `zxjxjhh` 并写回缓存。并发调用共享同一个
 * 模块级 Promise（单飞），抓取失败回退 `settings.planCode` 且不抛错。
 */
export async function ensureCachedPlanCode(
  client: ScraperClient,
  cache: CourseCache = courseCache,
  options: EnsurePlanCodeOptions = {},
): Promise<string> {
  if (cachedPlanCode) {
    return cachedPlanCode;
  }
  if (planCodeInFlight) {
    return planCodeInFlight;
  }

  planCodeInFlight = (async (): Promise<string> => {
    for (const mode of PLAN_CODE_MODES) {
      let storedPlanCode: string | null = null;
      try {
        storedPlanCode = await cache.getPlanCode(mode);
      } catch {
        storedPlanCode = null;
      }
      if (storedPlanCode) {
        cachedPlanCode = storedPlanCode;
        return storedPlanCode;
      }
    }

    try {
      // 强制刷新：旧缓存可能缺少 planCode，命中缓存不会走网络，也就无法推断。
      // 这里只为推断学期，跳过人数刷新，避免触发全量刷新人数。
      await fetchAvailableCourses(client, {
        mode: "free",
        forceRefresh: true,
        cache,
        baseUrl: options.baseUrl,
        now: options.now,
        refreshEnrollments: false,
      });
    } catch {
      // 抓取失败不阻断课程浏览与刷新人数，回退 settings.planCode。
    }
    return getCachedPlanCode();
  })();

  try {
    return await planCodeInFlight;
  } finally {
    planCodeInFlight = null;
  }
}

// ── 实时课余量（viewXkCount）─────────────────────────────────

/**
 * 调用 viewXkCount 获取单门课程实时已选人数。
 * 返回已选人数；请求失败或响应非整数返回 null。
 */
export async function fetchCourseEnrollment(
  client: ScraperClient,
  planCode: string,
  courseCode: string,
  seqCode: string,
  options: EnrollmentFetchOptions = {},
): Promise<number | null> {
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const url =
    `${baseUrl}/student/courseSelect/selectCourse/viewXkCount/` +
    `${planCode}/${courseCode}/${seqCode}`;
  try {
    const response = await client.fetch(url, {
      method: "GET",
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        Accept: "application/json, text/javascript, */*; q=0.01",
        Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
      },
      timeoutMs: 10_000,
    });
    if (response.statusCode >= 400) {
      return null;
    }
    const text = responseText(response).trim();
    if (!text || !/^[+-]?\d+$/u.test(text)) {
      return null;
    }
    return Number(text);
  } catch {
    return null;
  }
}

/** `refreshEnrollments` 的输入项：只需课程标识，`enrolled` 由刷新结果回填。 */
export interface EnrollmentTarget {
  course_code: string;
  seq_code: string;
  enrolled?: number;
}

export interface RefreshEnrollmentsOptions {
  /** 并发上限；默认取 `settings.enrollmentRefreshConcurrency`，限制 1–16。 */
  concurrency?: number;
  /** 查询使用的学期；缺省回退 `getCachedPlanCode()`。 */
  planCode?: string | null;
  baseUrl?: string;
  /** 每完成一门回调（`done`/`total`），用于进度展示。 */
  onProgress?: (done: number, total: number) => void;
  /** 返回 `true` 时停止派发新任务（如客户端断开）。 */
  shouldStop?: () => boolean;
}

export interface RefreshEnrollmentsResult {
  updated: number;
  failed: number;
}

/**
 * 并发刷新多门课程的实时已选人数，就地写回 `course.enrolled`。
 *
 * 并发上限默认取配置（8，范围 1–16），禁止无限并发；单门失败只计入
 * `failed` 并跳过，不影响其它课程。返回成功与失败计数。
 */
export async function refreshEnrollments(
  client: ScraperClient,
  courses: EnrollmentTarget[],
  options: RefreshEnrollmentsOptions = {},
): Promise<RefreshEnrollmentsResult> {
  const total = courses.length;
  if (total === 0) {
    return { updated: 0, failed: 0 };
  }
  const requested = Math.trunc(
    options.concurrency ?? settings.enrollmentRefreshConcurrency,
  );
  const concurrency = Math.min(16, Math.max(1, requested || 1));
  const effectivePlanCode = options.planCode || getCachedPlanCode();

  let nextIndex = 0;
  let done = 0;
  let updated = 0;
  let failed = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (options.shouldStop?.()) {
        return;
      }
      const index = nextIndex;
      nextIndex += 1;
      if (index >= total) {
        return;
      }
      const course = courses[index]!;
      const enrolled = await fetchCourseEnrollment(
        client,
        effectivePlanCode,
        course.course_code,
        course.seq_code,
        { baseUrl: options.baseUrl },
      );
      if (enrolled !== null) {
        course.enrolled = enrolled;
        updated += 1;
      } else {
        failed += 1;
      }
      done += 1;
      options.onProgress?.(done, total);
    }
  };

  const workers = Math.min(concurrency, total);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { updated, failed };
}

/**
 * 顺序获取多门课程的实时已选人数，直接更新传入课程的 `enrolled`。
 * 单门失败不影响其他课程；`remaining` 保持不变。
 *
 * 保留此导出以兼容既有调用，内部复用 `refreshEnrollments`（并发 1 = 顺序）。
 */
export async function batchFetchEnrollments(
  client: ScraperClient,
  courses: CourseInfo[],
  planCode?: string | null,
  options: EnrollmentFetchOptions = {},
): Promise<CourseInfo[]> {
  if (courses.length === 0) {
    return courses;
  }
  await refreshEnrollments(client, courses, {
    concurrency: 1,
    planCode,
    baseUrl: options.baseUrl,
  });
  return courses;
}
