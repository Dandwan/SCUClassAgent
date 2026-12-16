# models/schemas.py

## 功能

Pydantic 数据模型定义。为所有 API 响应提供结构化数据模型。定义 `CourseInfo`、`ScheduleCourse`、`TimeSlot`、`CourseFilter`、`FilterOption`、`FilterOptions`、`SelectCourseRequest`、选课/抢课请求模型、`PaginatedData[T]` 和 `ApiResponse[T]`。上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串。TimeSlot.duration 上限从 4 扩大到 12。

任务 005 追加模拟课表与分析的契约模型（既有模型未改动）：`PeriodTime`、`StressWeights`、`PlanSettings`、`PlanItem`、`Plan`、`PlanSummary`、`DayAnalysis`、`WeekPoint`、`PlanConflict`、`PlanAnalysis`，以及请求模型 `PlanCreateRequest`、`PlanRenameRequest`、`PlanItemAddRequest`、`PlanItemPatchRequest`。`PlanSettings.periods` 允许为空（表示使用配置默认 12 节），非空时必须是完整的 1-12 节且不重复；计划名称去首尾空格后不得为空。

## 关系

### 被导入

- `scraper/courses.py` — 使用 `CourseInfo`、`TimeSlot`
- `scraper/schedule.py` — 使用 `ScheduleCourse`、`TimeSlot`
- `routers/courses.py` — 使用 `SelectCourseRequest`
- `plans/course_resolver.py` — 使用 `CourseInfo`、`ScheduleCourse`、`PlanItem`
- `plans/store.py` — 使用 `Plan`、`PlanItem`、`PlanSettings`、`PlanSummary`、`PeriodTime`、`StressWeights`
- `plans/metrics.py` — 使用 `PlanItem`、`DayMetrics`、`PlanMetrics`
- `plans/optimizer.py` — 使用 `OptimizeConstraints`、`OptimizeResult`、`PlanConflict`、`PlanItem`
- `plans/tools.py` — 使用查询、预览、批量、指标与优化契约
- `routers/plans.py` — 使用计划设置、批量、预览、指标与优化请求模型
- `routers/ratings.py` — 使用 `RatingsStatus`、`RatingsToggleRequest`（任务 010 s7）

## 关键词

### 类

- `TimeSlot` — 上课时间段（weekday 1-7, start_period 1-12, duration 1-12）
- `CourseInfo` — 课程信息。含 course_code, seq_code, name, teachers, credit, exam_type, department, department_code, course_category, course_category_code, course_category2, course_category2_code, selection_mode, restriction, time_slots, campus, classroom, capacity, enrolled, remaining, week_desc
- `ScheduleCourse` — 课表课程。含 course_code, seq_code, name, teachers, credit, course_property, course_category, status, time_slots, campus, classroom, week_desc
- `CourseFilter` — 筛选参数（mode, keyword, campus, teacher, department, course_category, hide_conflict, page, page_size）
- `FilterOption` — 筛选选项（code-name 对）
- `FilterOptions` — 筛选选项集合（departments, categories, categories2, campuses 列表）
- `SelectCourseRequest` — 选课提交请求（course_code, seq_code, fajhh, token_value, input_code, deal_type）
- `PaginatedData[T]` — 分页数据包装（items, total, page, page_size）
- `ApiResponse[T]` — 通用 API 响应包装（success, data, error）
- `PeriodTime` — 单节课起止钟点（period 1-12, start/end 为 HH:MM）
- `StressWeights` — 压力公式权重（per_period, early_penalty, late_penalty, consecutive_penalty, campus_transfer_penalty，均非负）
- `PlanSettings` — 模拟课表设置（12 节作息、睡眠+洗漱分钟、午觉阈值、压力权重）
- `PlanItem` — 计划中的课程项（课程信息 + weeks + 容量 + locked/required + source + snapshot_at）
- `Plan` — 命名的模拟课表（id, name, items, created_at, updated_at）
- `PlanSummary` — 计划列表摘要（id, name, item_count, total_credit, updated_at）
- `DayAnalysis` — 单日分析结果（期望/P80 课时与压力、满课概率、午休/晚餐/过夜窗口、午觉充足概率）
- `WeekPoint` — 周次折线点（week, daily_avg_stress, weekly_total_stress, expected_periods）
- `PlanConflict` — 课程时间冲突（course_a, course_b, weekday, overlap_periods）
- `PlanAnalysis` — 计划分析结果（plan_id, generated_at, iterations, days, weeks, conflicts, notes）
- `PlanCreateRequest` — 新建计划请求（name, from_schedule）
- `PlanRenameRequest` — 重命名请求（name）
- `PlanItemAddRequest` — 加课请求（course_code, seq_code）
- `PlanItemPatchRequest` — 课程项更新请求（locked/required 可空）
- `PlanVersionSummary` — 版本列表项（version_id、created_at、source=manual/ai、label、item_count、total_credit）
- `PlanVersionDetail` — 版本完整快照（在摘要基础上增加 `plan`）；内部别名 `PlanVersion`
- `SelectPreflightItem` / `SelectPreflightResult` — 一键选课预检的逐门原因与候选/跳过/失败三组清单（任务 007 s4）

### 函数

- `PlanSettings._validate_periods` — 校验非空 periods 恰为 1-12 节且不重复
- `PlanCreateRequest._strip_name` / `PlanRenameRequest._strip_name` — 去空格并拒绝空名称

## 任务 005 追加（资格/强选）

- `PlanSettings` 增加 `my_major`、`my_grade`。
- `PlanItem` 增加 `department`、`restriction`、`selection_mode`、`selectable`、`select_reasons`、`forced`。
- 新增 `PlanItemEligibility`；`PlanAnalysis` 增加 `items`；`PlanItemAddRequest` 增加 `force`。

## 审查修复（s5）

- `PlanItemPatchRequest` 增加 `forced: Optional[bool]`，支持撤销强制加入。

## 任务 006 追加（通用工具层，s1）

- `PlanItem` 追加 `course_category`、`course_category2`，用于优化器类别偏好与查询展示；旧数据缺省为空字符串，兼容既有计划 JSON。
- 新增查询契约 `CourseQuery`（keyword/mode/campus/department/course_category/teacher、weekdays、period_from/to、min/max_credit、only_available、limit/offset）。
- 新增派生指标 `DayMetrics`（occupied_periods、early_count、late_count、earliest/latest_period、evening_free、free_day）与 `PlanMetrics`（days、evening_free_weekdays、free_weekdays、total_early、total_late、total_credit）。
- 新增只读预览 `PlanPreviewRequest` / `PlanPreviewResult`（selectable、reasons、conflicts、would_add、plan_metrics_after）。
- 新增批量 `PlanItemsBatchRequest`（items、replace）与替换 `PlanItemReplaceRequest`。
- 新增优化 `OptimizeConstraints`（forbidden_periods、max_early、max_late、min/max_credit、preferred_categories、preferred_keywords、weights）、`OptimizeRequest`（candidate_limit、constraints、apply）与 `OptimizeResult`（selected、metrics、score、feasible、applied、notes）。
- 以上均为追加，不改变既有字段语义。

## 任务 006 追加（计划版本历史，s2）

- 新增 `PlanVersionSummary` 与 `PlanVersionDetail`（后者含完整 `plan` 快照）；`PlanVersion` 为 `PlanVersionDetail` 的别名。
- `source` 限定为 `manual`/`ai`，用于区分用户操作与 AI 工具触发的变更。
- 计划详情模型 `Plan` 保持不含 history，版本历史只经独立端点返回摘要。

## 被依赖

<!-- 无已知消费者 -->


## 审查收尾（s6）

- `OptimizeRequest.apply` 描述更新为「版本化、可回滚；保留锁定/必选/强制课程」。

## 任务 007 s1（基本要求与预制课程）

- `PlanSettings` 新增基本要求字段，均带默认值以兼容旧 JSON：`campus`、`expected_credits`、`expected_course_count`、`required_courses`、`preferred_tags`、`avoid_tags`、`interest_directions`、`disinterest_directions`、`extra_notes`、`campus_transfer_minutes`。`sleep_wash_minutes`、`nap_sufficient_minutes`、`stress_weights` 保留为分析引擎内部默认值。
- `PlanItem` 新增 `course_property`（课程属性）与 `prefab`（是否预制课程）。
- `PlanItemPatchRequest` 新增可选 `prefab`，支持切换预制标记。

## 任务 007 s4（一键选课预检）

- 新增 `SelectPreflightItem`（course_code、seq_code、name、已去重的 `reasons`）与
  `SelectPreflightResult`（`candidates`、`skipped`、`failed` 三组清单），用于一键选课只读预检；
  不包含任何真实选课请求/结果字段。

## 任务 010 s4（计划周序列）

- 新增 `PlanSeries`：单条统计图周序列，字段 `day`（`all`/`1`-`7`）、`period`
  （`all`/`morning`/`afternoon`/`evening`）、`metric`（`stress`/`periods`/
  `full_probability`）、`unit`（`score`/`periods`/`probability`）与 `values`。
  `values` 与响应 `weeks` 一一对齐，保留 4 位小数且不含 NaN。
- 新增 `PlanSeriesResponse`：`plan_id`、`weeks`（1..max_week）与 `series` 列表。
- 均为追加模型，不改变既有分析/计划模型字段与语义。


## 任务 010 s7（评价数据状态）

- 新增 `RatingsCounts`：`teachers`、`courses`、`evaluations` 三个计数。
- 新增 `RatingsStatus`：`enabled`、`data_present`、`schema_version`、`generated_at`、
  `imported_at`、`source`、`counts`、`error`；只描述状态与统计，不含本机路径、
  原始文件内容或评价正文。
- 新增 `RatingsToggleRequest`：`enabled`，用于启用/停用评价数据。
- 均为追加模型，不改变既有课程/计划/AI 模型。
