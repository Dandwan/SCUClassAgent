# 选课工具/server/src/models/schemas.ts

## 功能

用 zod 对齐原 Python `backend/models/schemas.py` 的全部契约模型、枚举、默认值、可选字段与请求体，并补充 AI 上游/对话模型。每个 schema 以 camelCase 导出，类型通过 `z.infer` 以模型名导出，供路由、存储、分析与前端契约复用。统一响应包装为 `{ success, data, error }`。

覆盖模型：

- 基础：`TimeSlot`、`CourseInfo`、`ScheduleCourse`、`CourseFilter`、`FilterOption(s)`；
- 抢课/选课：`GrabCourseItem`、`StartGrabRequest`、`GrabCourseStatusItem`、`StopGrabRequest`、`GrabCaptchaSubmitRequest`、`AddGrabCoursesRequest`、`CourseIdentifier`、`RefreshEnrollmentRequest`、`EnrollmentUpdate`、`SelectCourseRequest`、`BatchSelectItem`、`SingleSelectResult`、`BatchSelectCourseRequest`；
- 通用：`PaginatedData<T>`、`ApiResponse<T>` 及对应 schema 工厂；
- 计划：`PeriodTime`、`StressWeights`、`PlanSettings`、`PlanItem`、`PlanItemEligibility`、`Plan`、`PlanSummary`、`DayAnalysis`、`WeekPoint`、`PlanSeries(Response)`、`PlanConflict`、`PlanAnalysis`；
- 请求/工具：`PlanCreateRequest`、`PlanRenameRequest`、`PlanItemAddRequest`、`PlanItemPatchRequest`、`SelectPreflightItem/Result`、`CourseQuery`、`DayMetrics`、`PlanMetrics`、`PlanPreviewRequest/Result`、`PlanItemsBatchRequest`、`PlanItemReplaceRequest`、`OptimizeConstraints`、`OptimizeRequest`、`OptimizeResult`、`PlanVersionSummary/Detail`；
- 评价库：`RatingsCounts`、`RatingsStatus`、`RatingsToggleRequest`、`RatingsDistributions`、`TeacherRatingSummary`、`CourseRatingSummary`、`TeacherRatingCourse`、`RatingEvaluation`、`RatingEvaluationPage`、`TeacherRatingDetail`、`CourseRatingTeacher`、`CourseRatingDetail`、`RatingsTeacher/CourseSearchResult`、`RatingsResolveRequest`、`RatingsMatchInfo`、`RatingsResolved`、`RatingsResolveBatchItem/Request/ItemResult/Result`；
- AI：`AiProviderCreate/Update/Public/TestRequest/TestResult`、`ChatRequest`、`AskUserAnswer`。

任务 011 新增课表分类契约：

- `PlanKind`（`planKindSchema`）为 `temporary` / `candidate` / `constant`；`EditablePlanKind`（`editablePlanKindSchema`）仅 `temporary` / `candidate`，供用户与 Agent 切换类型。
- `Plan.kind`、`PlanSummary.kind` 默认 `candidate`；`PlanItem.constant` 默认 `false`。旧 JSON 缺字段由 zod 补齐，`prefab` 保留仅为兼容，不再参与新逻辑。
- `PlanKindUpdateRequest` 只接受临时/候选；恒定课表状态与同步模型：`ConstantPlanStatus`（`exists`、`needs_bootstrap`、`schedule_available`、`missing_from_schedule`、`dismissed`）、`ConstantMissingCourse`、`ConstantPlanSyncResult`、`ConstantPlanBootstrapResult`、`CleanupTemporaryResult`。

任务 013 新增课程位置筛选契约：

- `CourseQuery.slots`（`courseQuerySchema.slots`）：`{ weekday: 1-7, period: 1-12 }` 数组，默认 `[]`；非空时要求课程每个上课节次都命中选中格子（与前端一致），空数组不过滤。

校验要点：`PlanSettings.periods` 为空表示默认作息，非空必须是完整 1-12 节且不重复；计划名称去首尾空格后不得为空；`source` 仅 `catalog/schedule/manual`，版本 `source` 仅 `manual/ai`；`PlanSeries` 的 day/period/metric 使用固定枚举；`PlanAnalysis.iterations` 限制 1-5000；AI `base_url` 必须以 http(s) 开头并去除末尾斜杠；`AskUserAnswer.text` 上限 4000。

## 关系

### 调用 / 引用

- `zod` — 模型定义与校验

### 被依赖

- `选课工具/server/src/app.ts` — 统一错误处理识别 `ZodError`
- `选课工具/server/src/plans/store.ts` — 计划/课程项的读写与旧 JSON 补齐
- `选课工具/server/src/plans/constant.ts` — 恒定课表状态/同步/建立结果类型
- `选课工具/server/tests/schemas.test.ts` — 契约默认值与拒绝用例

## 关键词

### 枚举

- `PlanItem.source` — `catalog` / `schedule` / `manual`
- `Plan.kind` / `PlanSummary.kind` — `temporary` / `candidate` / `constant`（默认 `candidate`）
- `PlanKindUpdateRequest.kind` — 仅 `temporary` / `candidate`
- `PlanVersionSummary.source` — `manual` / `ai`
- `PlanSeries.day` — `all` / `1`-`7`
- `PlanSeries.period` — `all` / `morning` / `afternoon` / `evening`
- `PlanSeries.metric` — `stress` / `periods` / `full_probability`

### 泛型工厂

- `paginatedDataSchema(itemSchema)` — 分页包装
- `apiResponseSchema(dataSchema)` — `{ success, data, error }` 包装

## 被依赖

<!-- 无已知消费者 -->

