/**
 * API 契约模型（zod）— 对齐原 Python `models/schemas.py` 的全部模型、枚举、
 * 默认值、可选字段与请求体，并补充 AI 上游/对话相关契约。
 *
 * 约定：
 * - 字段名、默认值、取值范围与 Python 版保持一致，不新增、不改名、不删字段。
 * - 从 schema 推导的 TS 类型统一以模型名导出，供路由、存储与前端契约复用。
 * - 响应统一使用 `{ success, data, error }` 包装；提供泛型工厂与类型。
 */

import { z } from "zod";

// ── 基础 / 课程 / 选课 ───────────────────────────────────────

const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const timeSlotSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  start_period: z.number().int().min(1).max(12),
  duration: z.number().int().min(1).max(12),
});
export type TimeSlot = z.infer<typeof timeSlotSchema>;

export const courseInfoSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
  name: z.string(),
  teachers: z.array(z.string()).default(() => []),
  credit: z.number().default(0.0),
  exam_type: z.string().default(""),
  department: z.string().default(""),
  department_code: z.string().default(""),
  course_category: z.string().default(""),
  course_category_code: z.string().default(""),
  course_category2: z.string().default(""),
  course_category2_code: z.string().default(""),
  selection_mode: z.string().default(""),
  restriction: z.string().default(""),
  time_slots: z.array(timeSlotSchema).default(() => []),
  campus: z.string().default(""),
  classroom: z.string().default(""),
  capacity: z.number().int().default(0),
  enrolled: z.number().int().default(0),
  remaining: z.number().int().default(0),
  week_desc: z.string().default(""),
  selection_probability: z.number().default(0.0),
  matched_fields: z.array(z.string()).default(() => []),
});
export type CourseInfo = z.infer<typeof courseInfoSchema>;

export const scheduleCourseSchema = z.object({
  course_code: z.string(),
  seq_code: z.string().default(""),
  name: z.string(),
  teachers: z.array(z.string()).default(() => []),
  credit: z.number().default(0.0),
  course_property: z.string().default(""),
  course_category: z.string().default(""),
  status: z.string().default(""),
  time_slots: z.array(timeSlotSchema).default(() => []),
  campus: z.string().default(""),
  classroom: z.string().default(""),
  week_desc: z.string().default(""),
});
export type ScheduleCourse = z.infer<typeof scheduleCourseSchema>;

export const courseFilterSchema = z.object({
  keyword: z.string().nullable().optional().default(null),
  campus: z.string().nullable().optional().default(null),
  teacher: z.string().nullable().optional().default(null),
  department: z.string().nullable().optional().default(null),
  course_category: z.string().nullable().optional().default(null),
  mode: z.string().default("free"),
  hide_conflict: z.boolean().default(false),
  my_major: z.string().nullable().optional().default(null),
  page: z.number().int().min(1).default(1),
  page_size: z.number().int().min(1).max(200).default(50),
});
export type CourseFilter = z.infer<typeof courseFilterSchema>;

export const grabCourseItemSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
});
export type GrabCourseItem = z.infer<typeof grabCourseItemSchema>;

export const startGrabRequestSchema = z.object({
  courses: z.array(grabCourseItemSchema),
  start_time: z.string(),
  max_frequency: z.number().min(0.1).max(10.0),
});
export type StartGrabRequest = z.infer<typeof startGrabRequestSchema>;

export const grabCourseStatusItemSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
  status: z.string().default("pending"),
  message: z.string().default(""),
  attempts: z.number().int().default(0),
});
export type GrabCourseStatusItem = z.infer<typeof grabCourseStatusItemSchema>;

export const stopGrabRequestSchema = z.object({
  task_id: z.string(),
});
export type StopGrabRequest = z.infer<typeof stopGrabRequestSchema>;

export const grabCaptchaSubmitRequestSchema = z.object({
  task_id: z.string(),
  input_code: z.string(),
});
export type GrabCaptchaSubmitRequest = z.infer<
  typeof grabCaptchaSubmitRequestSchema
>;

export const addGrabCoursesRequestSchema = z.object({
  task_id: z.string(),
  courses: z.array(grabCourseItemSchema),
});
export type AddGrabCoursesRequest = z.infer<
  typeof addGrabCoursesRequestSchema
>;

export const courseIdentifierSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
});
export type CourseIdentifier = z.infer<typeof courseIdentifierSchema>;

export const refreshEnrollmentRequestSchema = z.object({
  courses: z.array(courseIdentifierSchema),
});
export type RefreshEnrollmentRequest = z.infer<
  typeof refreshEnrollmentRequestSchema
>;

export const enrollmentUpdateSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
  enrolled: z.number().int().default(0),
});
export type EnrollmentUpdate = z.infer<typeof enrollmentUpdateSchema>;

export const selectCourseRequestSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
  fajhh: z.string().default(""),
  token_value: z.string().default(""),
  input_code: z.string().default(""),
  deal_type: z.string().default("5"),
});
export type SelectCourseRequest = z.infer<typeof selectCourseRequestSchema>;

export const batchSelectItemSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
});
export type BatchSelectItem = z.infer<typeof batchSelectItemSchema>;

export const singleSelectResultSchema = z.object({
  course_code: z.string(),
  seq_code: z.string(),
  success: z.boolean().default(false),
  message: z.string().default(""),
  need_captcha: z.boolean().default(false),
});
export type SingleSelectResult = z.infer<typeof singleSelectResultSchema>;

export const batchSelectCourseRequestSchema = z.object({
  courses: z.array(batchSelectItemSchema),
  input_code: z.string().default(""),
  deal_type: z.string().default("5"),
});
export type BatchSelectCourseRequest = z.infer<
  typeof batchSelectCourseRequestSchema
>;

export const filterOptionSchema = z.object({
  code: z.string(),
  name: z.string(),
});
export type FilterOption = z.infer<typeof filterOptionSchema>;

export const filterOptionsSchema = z.object({
  departments: z.array(filterOptionSchema).default(() => []),
  categories: z.array(filterOptionSchema).default(() => []),
  categories2: z.array(filterOptionSchema).default(() => []),
  campuses: z.array(filterOptionSchema).default(() => []),
});
export type FilterOptions = z.infer<typeof filterOptionsSchema>;

// ── 通用响应包装 ─────────────────────────────────────────────

export interface PaginatedData<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export function paginatedDataSchema<T extends z.ZodTypeAny>(
  itemSchema: T,
): z.ZodType<PaginatedData<z.infer<T>>> {
  return z.object({
    items: z.array(itemSchema).default(() => []),
    total: z.number().int().default(0),
    page: z.number().int().default(1),
    page_size: z.number().int().default(50),
  });
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T | null;
  error?: string | null;
}

export function apiResponseSchema<T extends z.ZodTypeAny>(
  dataSchema: T,
): z.ZodType<ApiResponse<z.infer<T>>> {
  return z.object({
    success: z.boolean().default(true),
    data: dataSchema.nullable().optional(),
    error: z.string().nullable().optional(),
  });
}

// ── 模拟课表（计划）数据契约 ─────────────────────────────────

export const periodTimeSchema = z.object({
  period: z.number().int().min(1).max(12),
  start: z.string().regex(HHMM_PATTERN),
  end: z.string().regex(HHMM_PATTERN),
});
export type PeriodTime = z.infer<typeof periodTimeSchema>;

export const stressWeightsSchema = z.object({
  per_period: z.number().min(0).default(1.0),
  early_penalty: z.number().min(0).default(1.0),
  late_penalty: z.number().min(0).default(1.0),
  consecutive_penalty: z.number().min(0).default(0.5),
  campus_transfer_penalty: z.number().min(0).default(2.0),
});
export type StressWeights = z.infer<typeof stressWeightsSchema>;

const periodsSchema = z
  .array(periodTimeSchema)
  .superRefine((value, ctx) => {
    // 空列表表示「使用默认作息」；非空时必须是完整的 1-12 节且不重复。
    if (value.length === 0) {
      return;
    }
    if (value.length !== 12) {
      ctx.addIssue({ code: "custom", message: "periods 必须为 12 节" });
      return;
    }
    const sorted = value.map((item) => item.period).sort((a, b) => a - b);
    const expected = Array.from({ length: 12 }, (_, index) => index + 1);
    if (!sorted.every((period, index) => period === expected[index])) {
      ctx.addIssue({
        code: "custom",
        message: "periods 必须覆盖 1-12 节且不重复",
      });
    }
  })
  .default(() => []);

export const planSettingsSchema = z.object({
  periods: periodsSchema,
  sleep_wash_minutes: z.number().int().min(0).default(540),
  nap_sufficient_minutes: z.number().int().min(0).default(60),
  stress_weights: stressWeightsSchema.default(() => ({
    per_period: 1.0,
    early_penalty: 1.0,
    late_penalty: 1.0,
    consecutive_penalty: 0.5,
    campus_transfer_penalty: 2.0,
  })),
  my_major: z.string().max(100).default(""),
  my_grade: z.string().max(20).default(""),
  campus: z.string().max(50).default(""),
  expected_credits: z.number().min(0).default(0.0),
  expected_course_count: z.number().int().min(0).default(0),
  required_courses: z.array(z.string()).default(() => []),
  preferred_tags: z.array(z.string()).default(() => []),
  avoid_tags: z.array(z.string()).default(() => []),
  interest_directions: z.array(z.string()).default(() => []),
  disinterest_directions: z.array(z.string()).default(() => []),
  extra_notes: z.string().max(2000).default(""),
  campus_transfer_minutes: z.number().int().min(0).default(30),
});
export type PlanSettings = z.infer<typeof planSettingsSchema>;

/** 模拟课表类型：临时草稿 / 候选方案 / 恒定基线。 */
export const planKindSchema = z.enum(["temporary", "candidate", "constant"]);
export type PlanKind = z.infer<typeof planKindSchema>;

/** 用户可主动切换的方案类型（恒定课表仅由系统管理，不在此列）。 */
export const editablePlanKindSchema = z.enum(["temporary", "candidate"]);
export type EditablePlanKind = z.infer<typeof editablePlanKindSchema>;

export const planItemSchema = z.object({
  course_code: z.string(),
  seq_code: z.string().default(""),
  name: z.string().default(""),
  teachers: z.array(z.string()).default(() => []),
  credit: z.number().default(0.0),
  time_slots: z.array(timeSlotSchema).default(() => []),
  campus: z.string().default(""),
  classroom: z.string().default(""),
  department: z.string().default(""),
  course_category: z.string().default(""),
  course_category2: z.string().default(""),
  course_property: z.string().default(""),
  restriction: z.string().default(""),
  selection_mode: z.string().default(""),
  week_desc: z.string().default(""),
  weeks: z.array(z.number().int()).default(() => []),
  capacity: z.number().int().default(0),
  enrolled: z.number().int().default(0),
  remaining: z.number().int().default(0),
  locked: z.boolean().default(false),
  required: z.boolean().default(false),
  source: z.enum(["catalog", "schedule", "manual"]).default("manual"),
  snapshot_at: z.string().default(""),
  selectable: z.boolean().default(true),
  select_reasons: z.array(z.string()).default(() => []),
  forced: z.boolean().default(false),
  /** 旧「预制课程」标记，仅保留兼容；新逻辑改用 `constant`。 */
  prefab: z.boolean().default(false),
  /** 课程来自恒定课表（快照标记），Agent 不得编辑。 */
  constant: z.boolean().default(false),
});
export type PlanItem = z.infer<typeof planItemSchema>;

export const planItemEligibilitySchema = z.object({
  course_code: z.string(),
  seq_code: z.string().default(""),
  name: z.string().default(""),
  selectable: z.boolean().default(true),
  forced: z.boolean().default(false),
  reasons: z.array(z.string()).default(() => []),
  probability: z.number().min(0).max(1).default(0.0),
});
export type PlanItemEligibility = z.infer<typeof planItemEligibilitySchema>;

export const planSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: planKindSchema.default("candidate"),
  items: z.array(planItemSchema).default(() => []),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Plan = z.infer<typeof planSchema>;

export const planSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: planKindSchema.default("candidate"),
  item_count: z.number().int().default(0),
  total_credit: z.number().default(0.0),
  updated_at: z.string(),
});
export type PlanSummary = z.infer<typeof planSummarySchema>;

// ── 恒定课表状态与同步 ─────────────────────────────────────

export const constantMissingCourseSchema = z.object({
  course_code: z.string(),
  seq_code: z.string().default(""),
  name: z.string().default(""),
});
export type ConstantMissingCourse = z.infer<
  typeof constantMissingCourseSchema
>;

export const constantPlanStatusSchema = z.object({
  /** 恒定课表是否存在。 */
  exists: z.boolean().default(false),
  /** 恒定课表不存在或为空，且本会话尚未拒绝建立。 */
  needs_bootstrap: z.boolean().default(false),
  /** 当前会话是否可访问教务课表（决定能否建立/比对）。 */
  schedule_available: z.boolean().default(false),
  /** 恒定课表中已不在教务已选课程里的课程（只减不增的候选）。 */
  missing_from_schedule: z.array(constantMissingCourseSchema).default(() => []),
  /** 本进程内本 client 已选择「暂不更新」。 */
  dismissed: z.boolean().default(false),
});
export type ConstantPlanStatus = z.infer<typeof constantPlanStatusSchema>;

export const constantPlanSyncResultSchema = z.object({
  removed: z.array(constantMissingCourseSchema).default(() => []),
  plan: planSchema.nullable().optional().default(null),
});
export type ConstantPlanSyncResult = z.infer<
  typeof constantPlanSyncResultSchema
>;

export const constantPlanBootstrapResultSchema = z.object({
  created: z.boolean().default(false),
  plan: planSchema.nullable().optional().default(null),
});
export type ConstantPlanBootstrapResult = z.infer<
  typeof constantPlanBootstrapResultSchema
>;

export const cleanupTemporaryResultSchema = z.object({
  deleted: z.number().int().default(0),
  plan_ids: z.array(z.string()).default(() => []),
});
export type CleanupTemporaryResult = z.infer<
  typeof cleanupTemporaryResultSchema
>;

export const dayAnalysisSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  expected_periods: z.number().default(0.0),
  periods_p80: z.number().default(0.0),
  expected_stress: z.number().default(0.0),
  stress_p80: z.number().default(0.0),
  full_day_probability: z.number().default(0.0),
  lunch_window_minutes: z.number().int().nullable().optional().default(null),
  dinner_window_minutes: z.number().int().nullable().optional().default(null),
  overnight_free_minutes: z.number().int().nullable().optional().default(null),
  nap_sufficient_probability: z
    .number()
    .nullable()
    .optional()
    .default(null),
});
export type DayAnalysis = z.infer<typeof dayAnalysisSchema>;

export const weekPointSchema = z.object({
  week: z.number().int().min(1),
  daily_avg_stress: z.number().default(0.0),
  weekly_total_stress: z.number().default(0.0),
  expected_periods: z.number().default(0.0),
});
export type WeekPoint = z.infer<typeof weekPointSchema>;

export const planSeriesSchema = z.object({
  day: z.enum(["all", "1", "2", "3", "4", "5", "6", "7"]),
  period: z.enum(["all", "morning", "afternoon", "evening"]),
  metric: z.enum(["stress", "periods", "full_probability"]),
  unit: z.string().default(""),
  values: z.array(z.number()).default(() => []),
});
export type PlanSeries = z.infer<typeof planSeriesSchema>;

export const planSeriesResponseSchema = z.object({
  plan_id: z.string(),
  weeks: z.array(z.number().int()).default(() => []),
  series: z.array(planSeriesSchema).default(() => []),
});
export type PlanSeriesResponse = z.infer<typeof planSeriesResponseSchema>;

export const planConflictSchema = z.object({
  course_a: z.string(),
  course_b: z.string(),
  weekday: z.number().int().min(1).max(7),
  overlap_periods: z.array(z.number().int()).default(() => []),
});
export type PlanConflict = z.infer<typeof planConflictSchema>;

export const planAnalysisSchema = z.object({
  plan_id: z.string(),
  generated_at: z.string(),
  iterations: z.number().int().min(1).max(5000),
  days: z.array(dayAnalysisSchema).default(() => []),
  weeks: z.array(weekPointSchema).default(() => []),
  conflicts: z.array(planConflictSchema).default(() => []),
  items: z.array(planItemEligibilitySchema).default(() => []),
  notes: z.array(z.string()).default(() => []),
});
export type PlanAnalysis = z.infer<typeof planAnalysisSchema>;

const planNameSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => value.trim().length > 0, {
    message: "计划名称不能为空",
  })
  .transform((value) => value.trim());

export const planCreateRequestSchema = z.object({
  name: planNameSchema,
  from_schedule: z.boolean().default(false),
});
export type PlanCreateRequest = z.infer<typeof planCreateRequestSchema>;

export const planRenameRequestSchema = z.object({
  name: planNameSchema,
});
export type PlanRenameRequest = z.infer<typeof planRenameRequestSchema>;

export const planKindUpdateRequestSchema = z.object({
  kind: editablePlanKindSchema,
});
export type PlanKindUpdateRequest = z.infer<
  typeof planKindUpdateRequestSchema
>;

export const planItemAddRequestSchema = z.object({
  course_code: z.string().min(1),
  seq_code: z.string().default(""),
  force: z.boolean().default(false),
});
export type PlanItemAddRequest = z.infer<typeof planItemAddRequestSchema>;

export const planItemPatchRequestSchema = z.object({
  locked: z.boolean().nullable().optional().default(null),
  required: z.boolean().nullable().optional().default(null),
  forced: z.boolean().nullable().optional().default(null),
  prefab: z.boolean().nullable().optional().default(null),
});
export type PlanItemPatchRequest = z.infer<
  typeof planItemPatchRequestSchema
>;

// ── 一键选课只读预检 ─────────────────────────────────────────

export const selectPreflightItemSchema = z.object({
  course_code: z.string(),
  seq_code: z.string().default(""),
  name: z.string().default(""),
  reasons: z.array(z.string()).default(() => []),
});
export type SelectPreflightItem = z.infer<
  typeof selectPreflightItemSchema
>;

export const selectPreflightResultSchema = z.object({
  candidates: z.array(selectPreflightItemSchema).default(() => []),
  skipped: z.array(selectPreflightItemSchema).default(() => []),
  failed: z.array(selectPreflightItemSchema).default(() => []),
});
export type SelectPreflightResult = z.infer<
  typeof selectPreflightResultSchema
>;

// ── 通用工具层 ───────────────────────────────────────────────

export const courseQuerySchema = z.object({
  keyword: z.string().nullable().optional().default(null),
  mode: z.string().default("free"),
  campus: z.string().nullable().optional().default(null),
  department: z.string().nullable().optional().default(null),
  course_category: z.string().nullable().optional().default(null),
  teacher: z.string().nullable().optional().default(null),
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .default(() => []),
  slots: z
    .array(
      z.object({
        weekday: z.number().int().min(1).max(7),
        period: z.number().int().min(1).max(12),
      }),
    )
    .default(() => []),
  period_from: z
    .number()
    .int()
    .min(1)
    .max(12)
    .nullable()
    .optional()
    .default(null),
  period_to: z
    .number()
    .int()
    .min(1)
    .max(12)
    .nullable()
    .optional()
    .default(null),
  min_credit: z.number().min(0).nullable().optional().default(null),
  max_credit: z.number().min(0).nullable().optional().default(null),
  only_available: z.boolean().default(false),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});
export type CourseQuery = z.infer<typeof courseQuerySchema>;

export const dayMetricsSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  occupied_periods: z.array(z.number().int()).default(() => []),
  early_count: z.number().int().default(0),
  late_count: z.number().int().default(0),
  earliest_period: z.number().int().nullable().optional().default(null),
  latest_period: z.number().int().nullable().optional().default(null),
  evening_free: z.boolean().default(true),
  free_day: z.boolean().default(true),
});
export type DayMetrics = z.infer<typeof dayMetricsSchema>;

export const planMetricsSchema = z.object({
  days: z.array(dayMetricsSchema).default(() => []),
  evening_free_weekdays: z.array(z.number().int()).default(() => []),
  free_weekdays: z.array(z.number().int()).default(() => []),
  total_early: z.number().int().default(0),
  total_late: z.number().int().default(0),
  total_credit: z.number().default(0.0),
});
export type PlanMetrics = z.infer<typeof planMetricsSchema>;

const EMPTY_PLAN_METRICS: PlanMetrics = {
  days: [],
  evening_free_weekdays: [],
  free_weekdays: [],
  total_early: 0,
  total_late: 0,
  total_credit: 0,
};

export const planPreviewRequestSchema = z.object({
  course_code: z.string().min(1),
  seq_code: z.string().default(""),
});
export type PlanPreviewRequest = z.infer<
  typeof planPreviewRequestSchema
>;

export const planPreviewResultSchema = z.object({
  selectable: z.boolean().default(true),
  reasons: z.array(z.string()).default(() => []),
  conflicts: z.array(planConflictSchema).default(() => []),
  would_add: planItemSchema.nullable().optional().default(null),
  plan_metrics_after: planMetricsSchema.default(() => ({
    ...EMPTY_PLAN_METRICS,
  })),
});
export type PlanPreviewResult = z.infer<
  typeof planPreviewResultSchema
>;

export const planItemsBatchRequestSchema = z.object({
  items: z.array(planItemAddRequestSchema).default(() => []),
  replace: z.boolean().default(false),
});
export type PlanItemsBatchRequest = z.infer<
  typeof planItemsBatchRequestSchema
>;

export const planItemReplaceRequestSchema = z.object({
  old_course_code: z.string().min(1),
  old_seq_code: z.string().default(""),
  new_course_code: z.string().min(1),
  new_seq_code: z.string().default(""),
  force: z.boolean().default(false),
});
export type PlanItemReplaceRequest = z.infer<
  typeof planItemReplaceRequestSchema
>;

export const optimizeConstraintsSchema = z.object({
  forbidden_periods: z
    .record(z.string(), z.array(z.number().int()))
    .default(() => ({})),
  max_early: z.number().int().min(0).nullable().optional().default(null),
  max_late: z.number().int().min(0).nullable().optional().default(null),
  min_credit: z.number().min(0).nullable().optional().default(null),
  max_credit: z.number().min(0).nullable().optional().default(null),
  preferred_categories: z.array(z.string()).default(() => []),
  preferred_keywords: z.array(z.string()).default(() => []),
  weights: z.record(z.string(), z.number()).default(() => ({})),
});
export type OptimizeConstraints = z.infer<
  typeof optimizeConstraintsSchema
>;

export const optimizeRequestSchema = z.object({
  candidate_limit: z.number().int().min(1).max(500).default(60),
  constraints: optimizeConstraintsSchema.default(() => ({
    forbidden_periods: {},
    max_early: null,
    max_late: null,
    min_credit: null,
    max_credit: null,
    preferred_categories: [],
    preferred_keywords: [],
    weights: {},
  })),
  apply: z.boolean().default(false),
});
export type OptimizeRequest = z.infer<typeof optimizeRequestSchema>;

export const optimizeResultSchema = z.object({
  candidates_considered: z.number().int().default(0),
  selected: z.array(planItemSchema).default(() => []),
  metrics: planMetricsSchema.default(() => ({ ...EMPTY_PLAN_METRICS })),
  score: z.number().default(0.0),
  feasible: z.boolean().default(true),
  applied: z.boolean().default(false),
  notes: z.array(z.string()).default(() => []),
});
export type OptimizeResult = z.infer<typeof optimizeResultSchema>;

// ── 计划版本历史 ─────────────────────────────────────────────

export const planVersionSummarySchema = z.object({
  version_id: z.string(),
  created_at: z.string(),
  source: z.enum(["manual", "ai"]).default("manual"),
  label: z.string().default(""),
  item_count: z.number().int().default(0),
  total_credit: z.number().default(0.0),
});
export type PlanVersionSummary = z.infer<
  typeof planVersionSummarySchema
>;

export const planVersionDetailSchema = planVersionSummarySchema.extend({
  plan: planSchema,
});
export type PlanVersionDetail = z.infer<typeof planVersionDetailSchema>;

// ── 教师评价库 ───────────────────────────────────────────────

const ratingDistSchema = z
  .record(z.string(), z.number().int())
  .default(() => ({}));

export const ratingsCountsSchema = z.object({
  teachers: z.number().int().default(0),
  courses: z.number().int().default(0),
  evaluations: z.number().int().default(0),
});
export type RatingsCounts = z.infer<typeof ratingsCountsSchema>;

export const ratingsStatusSchema = z.object({
  enabled: z.boolean().default(false),
  data_present: z.boolean().default(false),
  schema_version: z.number().int().nullable().optional().default(null),
  generated_at: z.string().nullable().optional().default(null),
  imported_at: z.string().nullable().optional().default(null),
  source: z.string().default(""),
  counts: ratingsCountsSchema.default(() => ({
    teachers: 0,
    courses: 0,
    evaluations: 0,
  })),
  error: z.string().nullable().optional().default(null),
});
export type RatingsStatus = z.infer<typeof ratingsStatusSchema>;

export const ratingsToggleRequestSchema = z.object({
  enabled: z.boolean(),
});
export type RatingsToggleRequest = z.infer<
  typeof ratingsToggleRequestSchema
>;

export const ratingsDistributionsSchema = z.object({
  rate_dist: ratingDistSchema,
  check_dist: ratingDistSchema,
  score_dist: ratingDistSchema,
  exam_dist: ratingDistSchema,
});
export type RatingsDistributions = z.infer<
  typeof ratingsDistributionsSchema
>;

const EMPTY_RATINGS_DISTRIBUTIONS: RatingsDistributions = {
  rate_dist: {},
  check_dist: {},
  score_dist: {},
  exam_dist: {},
};

export const teacherRatingSummarySchema = z.object({
  key: z.string(),
  name: z.string().default(""),
  college: z.string().default(""),
  same_name_group: z.string().default(""),
  avg_rate: z.number().nullable().optional().default(null),
  evaluation_count: z.number().int().default(0),
  course_count: z.number().int().default(0),
  check_dist: ratingDistSchema,
  score_dist: ratingDistSchema,
  exam_dist: ratingDistSchema,
});
export type TeacherRatingSummary = z.infer<
  typeof teacherRatingSummarySchema
>;

export const courseRatingSummarySchema = z.object({
  key: z.string(),
  display_name: z.string().default(""),
  avg_rate: z.number().nullable().optional().default(null),
  evaluation_count: z.number().int().default(0),
  course_count: z.number().int().default(0),
  teacher_count: z.number().int().default(0),
});
export type CourseRatingSummary = z.infer<
  typeof courseRatingSummarySchema
>;

export const teacherRatingCourseSchema = z.object({
  id: z.string().default(""),
  name: z.string().default(""),
  campus: z.string().default(""),
  category: z.number().int().nullable().optional().default(null),
  rate: z.number().nullable().optional().default(null),
});
export type TeacherRatingCourse = z.infer<
  typeof teacherRatingCourseSchema
>;

export const ratingEvaluationSchema = z.object({
  id: z.string(),
  course_id: z.string().default(""),
  course_name: z.string().default(""),
  rate: z.number().nullable().optional().default(null),
  check_probability: z.number().int().nullable().optional().default(null),
  score: z.number().int().nullable().optional().default(null),
  exam_method: z.number().int().nullable().optional().default(null),
  description: z.string().default(""),
  created_at: z.string().nullable().optional().default(null),
  joint_course: z.boolean().default(false),
});
export type RatingEvaluation = z.infer<typeof ratingEvaluationSchema>;

export const ratingEvaluationPageSchema = z.object({
  items: z.array(ratingEvaluationSchema).default(() => []),
  total: z.number().int().default(0),
  limit: z.number().int().default(20),
  offset: z.number().int().default(0),
});
export type RatingEvaluationPage = z.infer<
  typeof ratingEvaluationPageSchema
>;

const EMPTY_EVALUATION_PAGE: RatingEvaluationPage = {
  items: [],
  total: 0,
  limit: 20,
  offset: 0,
};

export const teacherRatingDetailSchema = z.object({
  key: z.string(),
  name: z.string().default(""),
  college: z.string().default(""),
  same_name_group: z.string().default(""),
  aliases: z.array(z.string()).default(() => []),
  avg_rate: z.number().nullable().optional().default(null),
  evaluation_count: z.number().int().default(0),
  course_count: z.number().int().default(0),
  stats: ratingsDistributionsSchema.default(() => ({
    ...EMPTY_RATINGS_DISTRIBUTIONS,
  })),
  courses: z.array(teacherRatingCourseSchema).default(() => []),
  evaluations: ratingEvaluationPageSchema.default(() => ({
    ...EMPTY_EVALUATION_PAGE,
  })),
});
export type TeacherRatingDetail = z.infer<
  typeof teacherRatingDetailSchema
>;

export const courseRatingTeacherSchema = z.object({
  key: z.string().default(""),
  name: z.string().default(""),
  college: z.string().default(""),
});
export type CourseRatingTeacher = z.infer<
  typeof courseRatingTeacherSchema
>;

export const courseRatingDetailSchema = z.object({
  key: z.string(),
  display_name: z.string().default(""),
  base_name: z.string().default(""),
  course_count: z.number().int().default(0),
  teacher_count: z.number().int().default(0),
  teachers: z.array(courseRatingTeacherSchema).default(() => []),
  campuses: z.array(z.string()).default(() => []),
  categories: z.array(z.number().int()).default(() => []),
  avg_rate: z.number().nullable().optional().default(null),
  evaluation_count: z.number().int().default(0),
  stats: ratingsDistributionsSchema.default(() => ({
    ...EMPTY_RATINGS_DISTRIBUTIONS,
  })),
  evaluations: ratingEvaluationPageSchema.default(() => ({
    ...EMPTY_EVALUATION_PAGE,
  })),
});
export type CourseRatingDetail = z.infer<
  typeof courseRatingDetailSchema
>;

export const ratingsTeacherSearchResultSchema = z.object({
  items: z.array(teacherRatingSummarySchema).default(() => []),
  total: z.number().int().default(0),
  limit: z.number().int().default(20),
  offset: z.number().int().default(0),
});
export type RatingsTeacherSearchResult = z.infer<
  typeof ratingsTeacherSearchResultSchema
>;

export const ratingsCourseSearchResultSchema = z.object({
  items: z.array(courseRatingSummarySchema).default(() => []),
  total: z.number().int().default(0),
  limit: z.number().int().default(20),
  offset: z.number().int().default(0),
});
export type RatingsCourseSearchResult = z.infer<
  typeof ratingsCourseSearchResultSchema
>;

export const ratingsResolveRequestSchema = z.object({
  course_name: z.string().default(""),
  teacher: z.string().default(""),
  department: z.string().default(""),
});
export type RatingsResolveRequest = z.infer<
  typeof ratingsResolveRequestSchema
>;

export const ratingsMatchInfoSchema = z.object({
  teacher_method: z.string().nullable().optional().default(null),
  course_method: z.string().nullable().optional().default(null),
});
export type RatingsMatchInfo = z.infer<typeof ratingsMatchInfoSchema>;

export const ratingsResolvedSchema = z.object({
  matched: z.boolean().default(false),
  teacher: teacherRatingSummarySchema.nullable().optional().default(null),
  course: courseRatingSummarySchema.nullable().optional().default(null),
  match: ratingsMatchInfoSchema.default(() => ({
    teacher_method: null,
    course_method: null,
  })),
});
export type RatingsResolved = z.infer<typeof ratingsResolvedSchema>;

export const ratingsResolveBatchItemSchema = z.object({
  course_code: z.string().default(""),
  seq_code: z.string().default(""),
  course_name: z.string().default(""),
  teacher: z.string().default(""),
  department: z.string().default(""),
});
export type RatingsResolveBatchItem = z.infer<
  typeof ratingsResolveBatchItemSchema
>;

export const ratingsResolveBatchRequestSchema = z.object({
  items: z.array(ratingsResolveBatchItemSchema).default(() => []),
});
export type RatingsResolveBatchRequest = z.infer<
  typeof ratingsResolveBatchRequestSchema
>;

export const ratingsResolveBatchItemResultSchema = ratingsResolvedSchema.extend({
  course_code: z.string().default(""),
  seq_code: z.string().default(""),
});
export type RatingsResolveBatchItemResult = z.infer<
  typeof ratingsResolveBatchItemResultSchema
>;

export const ratingsResolveBatchResultSchema = z.object({
  items: z.array(ratingsResolveBatchItemResultSchema).default(() => []),
});
export type RatingsResolveBatchResult = z.infer<
  typeof ratingsResolveBatchResultSchema
>;

// ── AI 上游与对话契约（补充自 ai/providers.py 与 routers/ai.py）──

const trimmedRequiredSchema = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, {
      message: "字段不能为空",
    })
    .transform((value) => value.trim());

const baseUrlSchema = z
  .string()
  .min(1)
  .max(500)
  .transform((value) => value.trim().replace(/\/+$/, ""))
  .refine(
    (value) =>
      value.length > 0 && /^https?:\/\//i.test(value),
    { message: "base_url 必须以 http:// 或 https:// 开头" },
  );

const optionalTrimmedMax = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .optional()
    .transform((value) =>
      value === null || value === undefined ? null : value.trim(),
    );

export const aiProviderCreateSchema = z.object({
  name: trimmedRequiredSchema(100),
  base_url: baseUrlSchema,
  model: trimmedRequiredSchema(200),
  api_key: optionalTrimmedMax(4096),
});
export type AiProviderCreate = z.infer<typeof aiProviderCreateSchema>;

export const aiProviderUpdateSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .transform((value) =>
      value === null || value === undefined ? null : value.trim(),
    )
    .refine((value) => value === null || value.length > 0, {
      message: "字段不能为空",
    }),
  base_url: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .transform((value) =>
      value === null || value === undefined
        ? null
        : value.trim().replace(/\/+$/, ""),
    )
    .refine(
      (value) =>
        value === null ||
        (value.length > 0 && /^https?:\/\//i.test(value)),
      { message: "base_url 不能为空或以非法协议开头" },
    ),
  model: z
    .string()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .transform((value) =>
      value === null || value === undefined ? null : value.trim(),
    )
    .refine((value) => value === null || value.length > 0, {
      message: "字段不能为空",
    }),
  api_key: optionalTrimmedMax(4096),
});
export type AiProviderUpdate = z.infer<typeof aiProviderUpdateSchema>;

export const aiProviderPublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  base_url: z.string(),
  model: z.string(),
  enabled: z.boolean().default(false),
  has_api_key: z.boolean().default(false),
  created_at: z.string().default(""),
});
export type AiProviderPublic = z.infer<typeof aiProviderPublicSchema>;

export const aiProviderTestRequestSchema = z.object({
  provider_id: z.string().nullable().optional().default(null),
  base_url: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .transform((value) =>
      value === null || value === undefined
        ? null
        : value.trim().replace(/\/+$/, ""),
    )
    .refine(
      (value) =>
        value === null ||
        value.length === 0 ||
        /^https?:\/\//i.test(value),
      { message: "base_url 必须以 http:// 或 https:// 开头" },
    ),
  model: optionalTrimmedMax(200),
  api_key: optionalTrimmedMax(4096),
});
export type AiProviderTestRequest = z.infer<
  typeof aiProviderTestRequestSchema
>;

export const aiProviderTestResultSchema = z.object({
  ok: z.boolean(),
  supports_tools: z.boolean(),
  status_code: z.number().int().nullable().optional().default(null),
  message: z.string(),
  latency_ms: z.number().int().default(0),
});
export type AiProviderTestResult = z.infer<
  typeof aiProviderTestResultSchema
>;

export const chatRequestSchema = z.object({
  conversation_id: z
    .string()
    .max(64)
    .nullable()
    .optional()
    .default(null),
  message: z.string().min(1).max(8000),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const askUserAnswerSchema = z.object({
  option_ids: z.array(z.string()).default(() => []),
  text: z.string().max(4000).default(""),
  discuss: z.boolean().default(false),
});
export type AskUserAnswer = z.infer<typeof askUserAnswerSchema>;
