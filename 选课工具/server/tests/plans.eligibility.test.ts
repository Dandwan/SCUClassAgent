import { describe, expect, it } from "vitest";

import {
  planItemSchema,
  planSchema,
  planSettingsSchema,
  timeSlotSchema,
  type PlanItem,
  type PlanSettings,
  type TimeSlot,
} from "../src/models/schemas.js";
import { analyzePlan } from "../src/plans/analysis.js";
import { evaluateItem } from "../src/plans/eligibility.js";

function baseSlot(
  weekday = 1,
  startPeriod = 1,
  duration = 2,
): TimeSlot {
  return timeSlotSchema.parse({
    weekday,
    start_period: startPeriod,
    duration,
  });
}

function makeItem(overrides: Record<string, unknown> = {}): PlanItem {
  return planItemSchema.parse({
    course_code: "C1",
    seq_code: "01",
    name: "课程一",
    source: "catalog",
    capacity: 10,
    remaining: 5,
    time_slots: [baseSlot()],
    weeks: [1, 2, 3],
    ...overrides,
  });
}

function makeSettings(overrides: Record<string, unknown> = {}): PlanSettings {
  return planSettingsSchema.parse(overrides);
}

function makePlan(items: PlanItem[]) {
  return planSchema.parse({
    id: "p",
    name: "p",
    items,
    created_at: "",
    updated_at: "",
  });
}

describe("余量", () => {
  it("满员目录课程不可选", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ remaining: 0 }),
      [],
      makeSettings(),
    );
    expect(selectable).toBe(false);
    expect(reasons.some((reason) => reason.includes("课余量"))).toBe(true);
  });

  it("课表来源忽略零余量", () => {
    const [selectable] = evaluateItem(
      makeItem({ source: "schedule", capacity: 0, remaining: 0 }),
      [],
      makeSettings(),
    );
    expect(selectable).toBe(true);
  });
});

describe("专业限制", () => {
  it("专业匹配可选", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限计算机科学与技术专业学生" }),
      [],
      makeSettings({ my_major: "计算机科学与技术" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("专业限制"))).toBe(false);
  });

  it("专业不匹配只是提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限计算机科学与技术专业学生" }),
      [],
      makeSettings({ my_major: "数学与应用数学" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("专业限制提示"))).toBe(
      true,
    );
  });

  it("未设置专业只是提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限计算机科学与技术专业学生" }),
      [],
      makeSettings({ my_major: "" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("未设置专业"))).toBe(true);
  });

  it("容量措辞不算专业限制", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "限选30人" }),
      [],
      makeSettings({ my_major: "数学与应用数学" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("限制说明"))).toBe(true);
  });
});

describe("年级提示", () => {
  it("年级不匹配只是提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限2024级学生" }),
      [],
      makeSettings({ my_grade: "2023" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("年级限制提示"))).toBe(
      true,
    );
  });

  it("未设置年级提示未校验", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限2024级学生" }),
      [],
      makeSettings({ my_grade: "" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("未设置年级"))).toBe(true);
  });
});

describe("冲突", () => {
  it("重叠节次不可选", () => {
    const first = makeItem({
      course_code: "A",
      time_slots: [baseSlot(2, 3, 2)],
    });
    const second = makeItem({
      course_code: "B",
      time_slots: [baseSlot(2, 4, 2)],
    });
    const [selectable, reasons] = evaluateItem(
      second,
      [first, second],
      makeSettings(),
    );
    expect(selectable).toBe(false);
    expect(reasons.some((reason) => reason.includes("时间冲突"))).toBe(true);
  });

  it("周次不重叠不冲突", () => {
    const first = makeItem({
      course_code: "A",
      weeks: [1, 2],
      time_slots: [baseSlot(2, 3, 2)],
    });
    const second = makeItem({
      course_code: "B",
      weeks: [3, 4],
      time_slots: [baseSlot(2, 3, 2)],
    });
    const [selectable] = evaluateItem(second, [first, second], makeSettings());
    expect(selectable).toBe(true);
  });
});

describe("软提示", () => {
  it("校区不一致只是提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ campus: "望江校区" }),
      [],
      makeSettings({ campus: "江安校区" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("校区提示"))).toBe(true);
  });

  it("同校区命中希望提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ campus: "江安校区" }),
      [],
      makeSettings({
        campus: "江安校区",
        preferred_tags: ["本校区"],
      }),
    );
    expect(selectable).toBe(true);
    expect(
      reasons.some((reason) => reason.includes("符合希望：本校区")),
    ).toBe(true);
  });

  it("缺少校区不伪造提示", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ campus: "江安校区" }),
      [],
      makeSettings({ campus: "" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("校区"))).toBe(false);
  });

  it("规避早八按 1-2 节", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ time_slots: [baseSlot(1, 2, 2)] }),
      [],
      makeSettings({ avoid_tags: ["早八"] }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("早八"))).toBe(true);
  });

  it("规避晚课按 9-12 节", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ time_slots: [baseSlot(3, 11, 2)] }),
      [],
      makeSettings({ avoid_tags: ["晚课"] }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("晚课"))).toBe(true);
  });

  it("必选课程名匹配名称与类别", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ name: "大学英语（综合）" }),
      [],
      makeSettings({ required_courses: ["英语", "体育"] }),
    );
    expect(selectable).toBe(true);
    expect(
      reasons.some((reason) => reason.includes("命中必选课程：英语")),
    ).toBe(true);
    expect(reasons.some((reason) => reason.includes("体育"))).toBe(false);
  });

  it("兴趣方向匹配类别", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ course_category: "人工智能" }),
      [],
      makeSettings({ interest_directions: ["人工智能"] }),
    );
    expect(selectable).toBe(true);
    expect(
      reasons.some((reason) => reason.includes("命中兴趣方向：人工智能")),
    ).toBe(true);
  });

  it("无法判断的规避词不伪造结论", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ name: "普通课程", course_category: "通识" }),
      [],
      makeSettings({ avoid_tags: ["给分低", "作业多"] }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("规避偏好"))).toBe(false);
  });

  it("提示去重且顺序稳定", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ name: "水课导论", course_category: "水课" }),
      [],
      makeSettings({
        required_courses: ["水课", "水课"],
        preferred_tags: ["水课", "水课"],
        interest_directions: ["水课"],
      }),
    );
    expect(selectable).toBe(true);
    expect(reasons.filter((reason) => reason === "符合希望：水课")).toHaveLength(
      1,
    );
    expect(
      reasons.filter((reason) => reason === "命中必选课程：水课"),
    ).toHaveLength(1);
    expect(
      reasons.filter((reason) => reason === "命中兴趣方向：水课"),
    ).toHaveLength(1);
    expect(reasons.indexOf("命中必选课程：水课")).toBeLessThan(
      reasons.indexOf("符合希望：水课"),
    );
  });
});

describe("只有硬性事实会阻断", () => {
  it("硬性条件通过时专业不匹配不阻断", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限计算机科学与技术专业学生", remaining: 5 }),
      [],
      makeSettings({ my_major: "数学与应用数学" }),
    );
    expect(selectable).toBe(true);
    expect(reasons.some((reason) => reason.includes("专业限制提示"))).toBe(
      true,
    );
  });

  it("余量仍是硬性", () => {
    const [selectable, reasons] = evaluateItem(
      makeItem({ restriction: "仅限计算机科学与技术专业", remaining: 0 }),
      [],
      makeSettings({ my_major: "数学与应用数学" }),
    );
    expect(selectable).toBe(false);
    expect(reasons.some((reason) => reason.includes("课余量"))).toBe(true);
    expect(reasons.some((reason) => reason.includes("专业限制提示"))).toBe(
      true,
    );
  });

  it("冲突仍是硬性", () => {
    const first = makeItem({
      course_code: "A",
      time_slots: [baseSlot(2, 3, 2)],
    });
    const second = makeItem({
      course_code: "B",
      time_slots: [baseSlot(2, 4, 2)],
    });
    const [selectable, reasons] = evaluateItem(
      second,
      [first, second],
      makeSettings(),
    );
    expect(selectable).toBe(false);
    expect(reasons.some((reason) => reason.includes("时间冲突"))).toBe(true);
  });
});

describe("强制分析", () => {
  it("强制不可选课程按概率 1", async () => {
    const course = makeItem({ remaining: 0, forced: true });
    const analysis = await analyzePlan(
      makePlan([course]),
      makeSettings(),
      50,
    );
    expect(analysis.items).toHaveLength(1);
    expect(analysis.items[0].probability).toBe(1.0);
    expect(analysis.items[0].forced).toBe(true);
    expect(
      analysis.days.reduce((total, day) => total + day.expected_periods, 0),
    ).toBeGreaterThan(0);
  });

  it("未强制不可选课程按概率 0", async () => {
    const course = makeItem({ remaining: 0, forced: false });
    const analysis = await analyzePlan(
      makePlan([course]),
      makeSettings(),
      50,
    );
    expect(analysis.items[0].probability).toBe(0.0);
    expect(
      analysis.days.reduce((total, day) => total + day.expected_periods, 0),
    ).toBe(0);
  });
});
