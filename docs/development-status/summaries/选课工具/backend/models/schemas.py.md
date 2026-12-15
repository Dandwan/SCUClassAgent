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
- `routers/plans.py` — 使用计划设置与请求模型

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

### 函数

- `PlanSettings._validate_periods` — 校验非空 periods 恰为 1-12 节且不重复
- `PlanCreateRequest._strip_name` / `PlanRenameRequest._strip_name` — 去空格并拒绝空名称

## 任务 005 追加（资格/强选）

- `PlanSettings` 增加 `my_major`、`my_grade`。
- `PlanItem` 增加 `department`、`restriction`、`selection_mode`、`selectable`、`select_reasons`、`forced`。
- 新增 `PlanItemEligibility`；`PlanAnalysis` 增加 `items`；`PlanItemAddRequest` 增加 `force`。

## 审查修复（s5）

- `PlanItemPatchRequest` 增加 `forced: Optional[bool]`，支持撤销强制加入。
