import { describe, expect, it } from "vitest";

import {
  aiProviderCreateSchema,
  aiProviderUpdateSchema,
  apiResponseSchema,
  askUserAnswerSchema,
  chatRequestSchema,
  courseInfoSchema,
  paginatedDataSchema,
  planAnalysisSchema,
  planCreateRequestSchema,
  planItemPatchRequestSchema,
  planItemSchema,
  planSeriesSchema,
  planSettingsSchema,
  planVersionSummarySchema,
  ratingsResolveBatchItemResultSchema,
  ratingsStatusSchema,
  timeSlotSchema,
} from "../src/models/schemas.js";

describe("基础模型", () => {
  it("TimeSlot 接受合法范围并拒绝越界", () => {
    expect(
      timeSlotSchema.parse({ weekday: 1, start_period: 1, duration: 2 }),
    ).toEqual({ weekday: 1, start_period: 1, duration: 2 });

    expect(
      timeSlotSchema.safeParse({ weekday: 0, start_period: 1, duration: 1 })
        .success,
    ).toBe(false);
    expect(
      timeSlotSchema.safeParse({ weekday: 8, start_period: 1, duration: 1 })
        .success,
    ).toBe(false);
    expect(
      timeSlotSchema.safeParse({ weekday: 1, start_period: 13, duration: 1 })
        .success,
    ).toBe(false);
    expect(
      timeSlotSchema.safeParse({ weekday: 1, start_period: 1, duration: 0 })
        .success,
    ).toBe(false);
  });

  it("CourseInfo 补齐全部默认值", () => {
    const course = courseInfoSchema.parse({
      course_code: "100001",
      seq_code: "01",
      name: "高等数学",
    });
    expect(course.teachers).toEqual([]);
    expect(course.credit).toBe(0);
    expect(course.exam_type).toBe("");
    expect(course.selection_probability).toBe(0);
    expect(course.matched_fields).toEqual([]);
    expect(course.time_slots).toEqual([]);
    expect(course.capacity).toBe(0);
  });
});

describe("计划模型", () => {
  it("PlanSettings 对旧 JSON 缺失字段补默认值", () => {
    const settings = planSettingsSchema.parse({});
    expect(settings.periods).toEqual([]);
    expect(settings.sleep_wash_minutes).toBe(540);
    expect(settings.nap_sufficient_minutes).toBe(60);
    expect(settings.stress_weights).toEqual({
      per_period: 1,
      early_penalty: 1,
      late_penalty: 1,
      consecutive_penalty: 0.5,
      campus_transfer_penalty: 2,
    });
    expect(settings.my_major).toBe("");
    expect(settings.my_grade).toBe("");
    expect(settings.campus).toBe("");
    expect(settings.expected_credits).toBe(0);
    expect(settings.expected_course_count).toBe(0);
    expect(settings.required_courses).toEqual([]);
    expect(settings.preferred_tags).toEqual([]);
    expect(settings.avoid_tags).toEqual([]);
    expect(settings.interest_directions).toEqual([]);
    expect(settings.disinterest_directions).toEqual([]);
    expect(settings.extra_notes).toBe("");
    expect(settings.campus_transfer_minutes).toBe(30);
  });

  it("PlanSettings.periods 为空或完整 12 节", () => {
    expect(planSettingsSchema.parse({ periods: [] }).periods).toEqual([]);

    const periods = Array.from({ length: 12 }, (_, index) => ({
      period: index + 1,
      start: "08:00",
      end: "08:45",
    }));
    expect(planSettingsSchema.parse({ periods }).periods).toHaveLength(12);

    expect(
      planSettingsSchema.safeParse({ periods: periods.slice(0, 11) }).success,
    ).toBe(false);

    const duplicated = periods.map((item, index) =>
      index === 11 ? { ...item, period: 11 } : item,
    );
    expect(
      planSettingsSchema.safeParse({ periods: duplicated }).success,
    ).toBe(false);

    const invalidTime = periods.map((item, index) =>
      index === 0 ? { ...item, start: "8:00" } : item,
    );
    expect(
      planSettingsSchema.safeParse({ periods: invalidTime }).success,
    ).toBe(false);
  });

  it("PlanItem 默认值与枚举", () => {
    const item = planItemSchema.parse({ course_code: "100001" });
    expect(item.seq_code).toBe("");
    expect(item.source).toBe("manual");
    expect(item.prefab).toBe(false);
    expect(item.forced).toBe(false);
    expect(item.locked).toBe(false);
    expect(item.required).toBe(false);
    expect(item.selectable).toBe(true);
    expect(item.weeks).toEqual([]);
    expect(item.select_reasons).toEqual([]);

    expect(
      planItemSchema.safeParse({ course_code: "1", source: "bot" }).success,
    ).toBe(false);
  });

  it("PlanCreateRequest 去除首尾空格并拒绝空名", () => {
    expect(planCreateRequestSchema.parse({ name: "  我的计划  " })).toEqual({
      name: "我的计划",
      from_schedule: false,
    });
    expect(planCreateRequestSchema.safeParse({ name: "   " }).success).toBe(
      false,
    );
    expect(planCreateRequestSchema.safeParse({ name: "" }).success).toBe(
      false,
    );
    expect(
      planCreateRequestSchema.safeParse({ name: "x".repeat(101) }).success,
    ).toBe(false);
  });

  it("PlanItemPatchRequest 默认全部为 null", () => {
    expect(planItemPatchRequestSchema.parse({})).toEqual({
      locked: null,
      required: null,
      forced: null,
      prefab: null,
    });
  });

  it("PlanSeries 维度枚举与非法值拒绝", () => {
    const parsed = planSeriesSchema.parse({
      day: "all",
      period: "morning",
      metric: "stress",
    });
    expect(parsed.unit).toBe("");
    expect(parsed.values).toEqual([]);

    expect(
      planSeriesSchema.safeParse({
        day: "8",
        period: "morning",
        metric: "stress",
      }).success,
    ).toBe(false);
    expect(
      planSeriesSchema.safeParse({
        day: "1",
        period: "night",
        metric: "stress",
      }).success,
    ).toBe(false);
    expect(
      planSeriesSchema.safeParse({
        day: "1",
        period: "all",
        metric: "unknown",
      }).success,
    ).toBe(false);
  });

  it("PlanAnalysis 迭代次数必须在 1-5000", () => {
    expect(
      planAnalysisSchema.safeParse({
        plan_id: "p",
        generated_at: "2026-01-01T00:00:00Z",
        iterations: 0,
      }).success,
    ).toBe(false);
    expect(
      planAnalysisSchema.safeParse({
        plan_id: "p",
        generated_at: "2026-01-01T00:00:00Z",
        iterations: 5001,
      }).success,
    ).toBe(false);
    expect(
      planAnalysisSchema.safeParse({
        plan_id: "p",
        generated_at: "2026-01-01T00:00:00Z",
      }).success,
    ).toBe(false);
  });

  it("PlanVersionSummary 来源枚举", () => {
    const version = planVersionSummarySchema.parse({
      version_id: "v1",
      created_at: "2026-01-01T00:00:00Z",
    });
    expect(version.source).toBe("manual");
    expect(
      planVersionSummarySchema.safeParse({
        version_id: "v1",
        created_at: "2026-01-01T00:00:00Z",
        source: "system",
      }).success,
    ).toBe(false);
  });
});

describe("评价库模型", () => {
  it("RatingsStatus 默认值与可空字段", () => {
    const status = ratingsStatusSchema.parse({});
    expect(status.enabled).toBe(false);
    expect(status.data_present).toBe(false);
    expect(status.schema_version).toBeNull();
    expect(status.generated_at).toBeNull();
    expect(status.imported_at).toBeNull();
    expect(status.counts).toEqual({
      teachers: 0,
      courses: 0,
      evaluations: 0,
    });
    expect(status.error).toBeNull();
  });

  it("RatingsResolveBatchItemResult 继承匹配结果并回显课程号", () => {
    const result = ratingsResolveBatchItemResultSchema.parse({
      course_code: "100001",
    });
    expect(result.seq_code).toBe("");
    expect(result.matched).toBe(false);
    expect(result.teacher).toBeNull();
    expect(result.course).toBeNull();
    expect(result.match).toEqual({
      teacher_method: null,
      course_method: null,
    });
  });
});

describe("通用响应与 AI 契约", () => {
  it("ApiResponse 与 PaginatedData 包装", () => {
    const response = apiResponseSchema(courseInfoSchema).parse({
      data: { course_code: "1", seq_code: "01", name: "课程" },
    });
    expect(response.success).toBe(true);
    expect(response.data?.name).toBe("课程");
    expect(response.error).toBeUndefined();

    const paginated = paginatedDataSchema(courseInfoSchema).parse({
      items: [{ course_code: "1", seq_code: "01", name: "课程" }],
    });
    expect(paginated.total).toBe(0);
    expect(paginated.page).toBe(1);
    expect(paginated.page_size).toBe(50);
    expect(paginated.items).toHaveLength(1);
  });

  it("AI 供应商创建校验名称与 base_url", () => {
    const provider = aiProviderCreateSchema.parse({
      name: "  主上游  ",
      base_url: "  https://api.example.com/v1/  ",
      model: "  gpt-test  ",
    });
    expect(provider.name).toBe("主上游");
    expect(provider.base_url).toBe("https://api.example.com/v1");
    expect(provider.model).toBe("gpt-test");
    expect(provider.api_key).toBeNull();

    expect(
      aiProviderCreateSchema.safeParse({
        name: "   ",
        base_url: "https://api.example.com",
        model: "m",
      }).success,
    ).toBe(false);
    expect(
      aiProviderCreateSchema.safeParse({
        name: "n",
        base_url: "ftp://api.example.com",
        model: "m",
      }).success,
    ).toBe(false);
  });

  it("AI 供应商更新允许空对象且不提供字段时为 null", () => {
    expect(aiProviderUpdateSchema.parse({})).toEqual({
      name: null,
      base_url: null,
      model: null,
      api_key: null,
    });
    expect(
      aiProviderUpdateSchema.safeParse({ name: "   " }).success,
    ).toBe(false);
  });

  it("ChatRequest 与 AskUserAnswer 默认值", () => {
    expect(
      chatRequestSchema.parse({ message: "你好" }),
    ).toEqual({ conversation_id: null, message: "你好" });
    expect(chatRequestSchema.safeParse({ message: "" }).success).toBe(false);

    expect(askUserAnswerSchema.parse({})).toEqual({
      option_ids: [],
      text: "",
      discuss: false,
    });
    expect(
      askUserAnswerSchema.safeParse({ text: "x".repeat(4001) }).success,
    ).toBe(false);
  });
});
