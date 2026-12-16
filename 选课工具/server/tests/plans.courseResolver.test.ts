import { describe, expect, it } from "vitest";

import {
  courseInfoSchema,
  scheduleCourseSchema,
  timeSlotSchema,
} from "../src/models/schemas.js";
import {
  courseToItem,
  scheduleCourseToItem,
} from "../src/plans/courseResolver.js";

describe("courseToItem", () => {
  it("目录来源保留容量字段并解析周次", () => {
    const course = courseInfoSchema.parse({
      course_code: "CS101",
      seq_code: "01",
      name: "程序设计",
      teachers: ["张三"],
      credit: 4.0,
      time_slots: [
        timeSlotSchema.parse({ weekday: 1, start_period: 1, duration: 2 }),
      ],
      campus: "江安",
      classroom: "一教A101",
      department: "计算机学院",
      course_category: "必修",
      week_desc: "1-16周",
      capacity: 100,
      enrolled: 30,
      remaining: 70,
    });

    const item = courseToItem(course);
    expect(item.source).toBe("catalog");
    expect(item.prefab).toBe(false);
    expect(item.capacity).toBe(100);
    expect(item.enrolled).toBe(30);
    expect(item.remaining).toBe(70);
    expect(item.weeks).toEqual(
      Array.from({ length: 16 }, (_, index) => index + 1),
    );
    expect(item.name).toBe("程序设计");
    expect(item.teachers).toEqual(["张三"]);
    expect(item.snapshot_at).toMatch(/\+00:00$/);
  });
});

describe("scheduleCourseToItem", () => {
  it("课表来源容量置 0 且必修为预制", () => {
    const required = scheduleCourseSchema.parse({
      course_code: "CS101",
      seq_code: "01",
      name: "程序设计",
      teachers: ["张三"],
      credit: 4.0,
      course_property: "必修",
      time_slots: [
        timeSlotSchema.parse({ weekday: 1, start_period: 1, duration: 2 }),
      ],
      week_desc: "1-16周",
    });

    const item = scheduleCourseToItem(required);
    expect(item.source).toBe("schedule");
    expect(item.prefab).toBe(true);
    expect(item.course_property).toBe("必修");
    expect(item.capacity).toBe(0);
    expect(item.enrolled).toBe(0);
    expect(item.remaining).toBe(0);
    expect(item.department).toBe("");
    expect(item.weeks).toEqual(
      Array.from({ length: 16 }, (_, index) => index + 1),
    );
  });

  it("选修课程不是预制", () => {
    const elective = scheduleCourseSchema.parse({
      course_code: "ART200",
      seq_code: "02",
      name: "艺术鉴赏",
      credit: 2.0,
      course_property: "选修",
      week_desc: "",
    });
    const item = scheduleCourseToItem(elective);
    expect(item.prefab).toBe(false);
    expect(item.weeks).toEqual([]);
  });
});
