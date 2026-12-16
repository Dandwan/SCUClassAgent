/**
 * 已有课表爬取器（对齐原 Python `scraper/schedule.py`）。
 *
 * 调用 `GET /student/courseSelect/thisSemesterCurriculum/callback`，
 * 从 `dateList[].selectCourseList[]` 提取课程；周次/节次/校区/教师字段映射
 * 与 Python 版一致。进程内缓存 `CACHE_TTL` 秒（默认 5 分钟）。
 */

import { settings } from "../config.js";
import { decodeBuffer } from "../lib/text.js";
import { upstreamError } from "../lib/errors.js";
import {
  scheduleCourseSchema,
  type ScheduleCourse,
  type TimeSlot,
} from "../models/schemas.js";
import { parseInteger, parseTeacher, type ScraperClient } from "./courses.js";
import type { HttpResponse } from "../lib/http.js";

export interface FetchScheduleOptions {
  forceRefresh?: boolean;
  baseUrl?: string;
  now?: () => number;
}

interface ScheduleCacheEntry {
  timestamp: number;
  courses: ScheduleCourse[];
}

let scheduleCache = new WeakMap<ScraperClient, ScheduleCacheEntry>();

/** 重置进程内课表缓存（仅测试用）。 */
export function resetScheduleCache(): void {
  scheduleCache = new WeakMap();
}

function responseText(response: HttpResponse): string {
  return decodeBuffer(response.body, response.headers["content-type"]);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOrEmpty(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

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

/**
 * 课表 `teachingTime` 兜底解析。
 *
 * 与原 Python `scraper/schedule.py` 相同：只识别 `星期X[Y-Z节]` 形式，
 * 不额外支持课程列表解析器的其它时间格式。
 */
export function parseScheduleTeachingTime(raw: string): TimeSlot[] {
  if (!raw) {
    return [];
  }
  const slots: TimeSlot[] = [];
  const pattern =
    /(星期[一二三四五六日]|周[一二三四五六日]?[1-7]?)\[(\d+)-(\d+)节\]/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const weekday = WEEKDAY_MAP[match[1] ?? ""] ?? 0;
    if (!weekday) {
      continue;
    }
    const start = Number(match[2]);
    const end = Number(match[3]);
    slots.push({
      weekday,
      start_period: start,
      duration: end - start + 1,
    });
  }
  return slots;
}

/**
 * 解析 `thisSemesterCurriculum/callback` 返回的单条课程。
 * 解析失败返回 null，由调用方跳过。
 */
export function parseScheduleItemFromApi(
  item: Record<string, unknown>,
): ScheduleCourse | null {
  try {
    const innerId = asRecord(item.id) ?? {};
    const courseCode = textOrEmpty(innerId.coureNumber);
    const seqCode = textOrEmpty(innerId.coureSequenceNumber);
    const name = textOrEmpty(item.courseName);
    if (!courseCode && !name) {
      return null;
    }

    const teachers = parseTeacher(item.attendClassTeacher ?? "");
    // 非法学分值与 Python `float(...)` 一致，使整条课程解析失败。
    const unitRaw = item.unit ?? 0;
    const credit = Number(String(unitRaw));
    if (!Number.isFinite(credit)) {
      throw new TypeError("invalid credit");
    }

    const timeSlots: TimeSlot[] = [];
    let campus = "";
    const classroomParts: string[] = [];
    let weekDesc = "";

    const timeList = Array.isArray(item.timeAndPlaceList)
      ? item.timeAndPlaceList
      : [];
    for (const entry of timeList) {
      const tp = asRecord(entry);
      if (!tp) {
        continue;
      }
      const weekday = parseInteger(tp.classDay);
      const startPeriod = parseInteger(tp.classSessions);
      const durationRaw = parseInteger(tp.continuingSession);
      const duration = durationRaw || 1;
      if (weekday && startPeriod) {
        timeSlots.push({
          weekday,
          start_period: startPeriod,
          duration,
        });
      }

      const campusName = textOrEmpty(tp.campusName);
      if (campusName && !campus.includes(campusName)) {
        campus = campusName;
      }
      const building = textOrEmpty(tp.teachingBuildingName);
      const room = textOrEmpty(tp.classroomName);
      if (building || room) {
        classroomParts.push(`${building}${room}`);
      }
      const description = textOrEmpty(tp.weekDescription);
      if (description && !weekDesc) {
        weekDesc = description;
      }
    }

    const classroom = classroomParts.length > 0
      ? classroomParts.join(" ")
      : "";

    let slots = timeSlots;
    if (slots.length === 0) {
      slots = parseScheduleTeachingTime(textOrEmpty(item.teachingTime));
    }

    return scheduleCourseSchema.parse({
      course_code: courseCode,
      seq_code: seqCode,
      name,
      teachers,
      credit,
      course_property: textOrEmpty(item.coursePropertiesName),
      course_category: textOrEmpty(item.courseCategoryName),
      status: textOrEmpty(item.selectCourseStatusName),
      time_slots: slots,
      campus,
      classroom,
      week_desc: weekDesc,
    });
  } catch {
    return null;
  }
}

/** 解析课表 JSON 响应为课程列表。 */
export function parseScheduleResponse(raw: unknown): ScheduleCourse[] {
  const data = asRecord(raw) ?? {};
  const dateList = Array.isArray(data.dateList) ? data.dateList : [];
  const courses: ScheduleCourse[] = [];

  for (const dateEntry of dateList) {
    const entry = asRecord(dateEntry);
    if (!entry) {
      continue;
    }
    const selectList = Array.isArray(entry.selectCourseList)
      ? entry.selectCourseList
      : [];
    for (const item of selectList) {
      const record = asRecord(item);
      if (!record) {
        continue;
      }
      const course = parseScheduleItemFromApi(record);
      if (course) {
        courses.push(course);
      }
    }
  }

  return courses;
}

/** 获取当前用户已有课表（带进程内缓存）。 */
export async function fetchUserSchedule(
  client: ScraperClient,
  options: FetchScheduleOptions = {},
): Promise<ScheduleCourse[]> {
  const forceRefresh = options.forceRefresh ?? false;
  const baseUrl = options.baseUrl ?? settings.jwBaseUrl;
  const now = options.now ?? Date.now;

  if (!forceRefresh) {
    const cached = scheduleCache.get(client);
    if (
      cached &&
      now() / 1000 - cached.timestamp < settings.cacheTtl
    ) {
      return cached.courses;
    }
  }

  const url = `${baseUrl}/student/courseSelect/thisSemesterCurriculum/callback`;
  let response: HttpResponse;
  try {
    response = await client.fetch(url, { method: "GET" });
  } catch (error) {
    throw upstreamError(
      "课表数据获取失败，教务系统暂时无法访问",
      undefined,
      error,
    );
  }
  if (response.statusCode >= 400) {
    throw upstreamError("课表数据获取失败，教务系统暂时无法访问", {
      statusCode: response.statusCode,
    });
  }

  let rawData: unknown;
  try {
    rawData = JSON.parse(responseText(response));
  } catch (error) {
    throw upstreamError(
      "课表数据获取失败，教务系统返回非法 JSON",
      undefined,
      error,
    );
  }

  const courses = parseScheduleResponse(rawData);
  scheduleCache.set(client, { timestamp: now() / 1000, courses });
  return courses;
}
