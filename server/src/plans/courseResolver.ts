/**
 * 课程解析（移植自 `backend/plans/course_resolver.py`）。
 *
 * 把可选课程目录 / 真实课表转换为 `PlanItem`，并为加课请求按
 * `(course_code, seq_code)` 定位课程。只复用既有 scraper 与教务会话客户端，
 * 不新增网络请求方式。
 *
 * 容量字段来源规则与旧版一致：目录来源保留容量/已选/余量，真实课表来源
 * 一律置 0；课程属性含「必修」的真实课表课程默认 `prefab=true`。
 */

import type {
  CourseInfo,
  PlanItem,
  ScheduleCourse,
} from "../models/schemas.js";
import { planItemSchema } from "../models/schemas.js";
import {
  fetchAvailableCourses,
  type ScraperClient,
} from "../scraper/courses.js";
import { fetchUserSchedule } from "../scraper/schedule.js";
import { parseWeeks } from "./weeks.js";

/** 对齐 Python `datetime.now(timezone.utc).isoformat()`（6 位微秒 + 显式时区）。 */
function nowIso(): string {
  const iso = new Date().toISOString();
  const withoutZ = iso.endsWith("Z") ? iso.slice(0, -1) : iso;
  const [datePart, timePart = "00:00:00"] = withoutZ.split("T");
  const [clock, millis = "000"] = timePart.split(".");
  return `${datePart}T${clock}.${millis.padEnd(3, "0")}000+00:00`;
}

function weeksOf(weekDesc: string): number[] {
  const [weeks] = parseWeeks(weekDesc);
  return weeks;
}

/** `CourseInfo`（可选课程目录）→ `PlanItem`，来源记为 catalog。 */
export function courseToItem(course: CourseInfo): PlanItem {
  return planItemSchema.parse({
    course_code: course.course_code,
    seq_code: course.seq_code,
    name: course.name,
    teachers: [...course.teachers],
    credit: course.credit,
    time_slots: course.time_slots.map((slot) => ({ ...slot })),
    campus: course.campus,
    classroom: course.classroom,
    department: course.department,
    course_category: course.course_category,
    course_category2: course.course_category2,
    restriction: course.restriction,
    selection_mode: course.selection_mode,
    week_desc: course.week_desc,
    weeks: weeksOf(course.week_desc),
    capacity: course.capacity,
    enrolled: course.enrolled,
    remaining: course.remaining,
    source: "catalog",
    snapshot_at: nowIso(),
    prefab: false,
  });
}

/**
 * `ScheduleCourse`（真实课表）→ `PlanItem`，容量字段置 0。
 *
 * 课程属性含「必修」的课程默认视为预制课程。
 */
export function scheduleCourseToItem(course: ScheduleCourse): PlanItem {
  return planItemSchema.parse({
    course_code: course.course_code,
    seq_code: course.seq_code,
    name: course.name,
    teachers: [...course.teachers],
    credit: course.credit,
    time_slots: course.time_slots.map((slot) => ({ ...slot })),
    campus: course.campus,
    classroom: course.classroom,
    department: "",
    course_property: course.course_property,
    restriction: "",
    selection_mode: "",
    week_desc: course.week_desc,
    weeks: weeksOf(course.week_desc),
    capacity: 0,
    enrolled: 0,
    remaining: 0,
    source: "schedule",
    snapshot_at: nowIso(),
    prefab: (course.course_property ?? "").includes("必修"),
  });
}

/** 获取真实课表并转换为 `PlanItem` 列表。 */
export async function scheduleItems(
  client: ScraperClient,
): Promise<PlanItem[]> {
  const courses = await fetchUserSchedule(client);
  return courses.map((course) => scheduleCourseToItem(course));
}

/**
 * 为加课请求定位课程。
 *
 * 先匹配自由选课目录（`mode="free"`），再匹配当前真实课表；
 * 命中后转换为 `PlanItem`，均未命中返回 `null`。
 */
export async function resolvePlanItem(
  client: ScraperClient,
  courseCode: string,
  seqCode: string,
): Promise<PlanItem | null> {
  const courses = await fetchAvailableCourses(client, { mode: "free" });
  for (const course of courses) {
    if (course.course_code === courseCode && course.seq_code === seqCode) {
      return courseToItem(course);
    }
  }

  const schedule = await fetchUserSchedule(client);
  for (const course of schedule) {
    if (course.course_code === courseCode && course.seq_code === seqCode) {
      return scheduleCourseToItem(course);
    }
  }
  return null;
}
