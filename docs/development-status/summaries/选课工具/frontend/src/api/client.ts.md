# frontend/src/api/client.ts

## 功能

API 客户端模块。封装所有后端 API 调用：登录/代理、课表、课程查询、选课/抢课，以及任务 005 追加的模拟课表（计划）接口。每个函数返回 Promise，统一错误处理（401 → 跳转到登录页），请求超时 15s。

`request()` 统一附加 `X-Client-Id` 请求头（由 `utils/clientId.ts` 生成），后端据此隔离模拟课表数据；头值仅前端生成，不含敏感信息。

`submitLogin()` 支持两种签名：新签名接受 `Record<string, string>` 字段对象（透传教务原始表单的任意字段集合），旧签名 `(username, password)` 作为 convenience wrapper 保留。

`fetchCourses()` 返回分页数据 `ApiResponse<PaginatedData<CourseInfo>>`。

模拟课表接口覆盖计划 CRUD、课程项增删改、设置读写与 `ensure-default`；静态路径 `/plans/settings`、`/plans/ensure-default` 与后端声明顺序一致。

## 关系

### 被导入

- `hooks/useAuth.ts` — 调用 `checkLoginStatus()`、`submitLogin()`
- `hooks/useCourses.ts` — 调用 `fetchCourses()`、`fetchSchedule()`、`fetchFilterOptions()`、`submitSelectCourse()`
- `hooks/usePlans.ts` — 调用全部计划查询/mutation 函数与版本历史接口
- `hooks/useOneClickSelect.ts` — 调用一键选课预检、批量选课与验证码图片接口
- `hooks/useAi.ts` — 调用 AI 上游 CRUD/test 与 SSE 对话/回答/重置
- `components/AiSidebar.tsx` — 使用 AI 对话事件类型与 `AskUserAnswer`
- `pages/SettingsPage.tsx` — 使用 `AiProvider`、`AiProviderTestResult` 类型
- `pages/LoginPage.tsx` — 调用 `checkLoginStatus()`、`submitLogin()`
- `pages/PlansPage.tsx` — 通过 hooks 间接使用计划接口

### 依赖

- `utils/clientId.ts` — `getClientId()` 提供 `X-Client-Id`

## 关键词

### 类型

- `LoginStatus` — `{logged_in: boolean}`
- `LoginSubmitResult` — `{success: boolean, error?: string}`
- `FilterOption` — `{code: string, name: string}` 筛选选项
- `FilterOptions` — `{departments, categories, categories2, campuses}` 筛选选项集合
- `PaginatedData<T>` — `{items, total, page, page_size}` 分页数据
- `CoursesQuery` — 课程查询参数（mode/keyword/campus/teacher/department/course_category/hide_conflict/sort_by/prob_min/prob_max/page/page_size 等）
- `TimeSlot` — `{weekday, start_period, duration}`
- `CourseInfo` — 完整可选课程信息
- `ScheduleCourse` — 课表课程信息
- `PeriodTime` / `StressWeights` / `PlanSettings` — 12 节作息、压力权重与计划设置
- `PlanItem` / `Plan` / `PlanSummary` — 模拟课表课程项、计划详情与列表摘要
- `DayAnalysis` / `WeekPoint` / `PlanConflict` / `PlanAnalysis` — 分析结果模型
- `EnsureDefaultResult` — `{created: boolean, plan: Plan | null}`
- `PlanItemSource` — `'catalog' | 'schedule' | 'manual'`
- `SelectPreflightItem` / `SelectPreflightResult` — 一键选课只读预检的逐门条目与候选/跳过/失败三组清单
- `ApiResponse[T]` — 通用响应

### 函数

- `request[T](url, options)` — 基础请求封装（超时、错误处理、X-Client-Id）
- `fetchLoginPage()` / `submitLogin()` / `checkLoginStatus()` — 登录与代理
- `fetchSchedule()` — GET /api/schedule
- `fetchCourses(filter?)` — GET /api/courses
- `fetchFilterOptions()` — GET /api/proxy/filter-options
- `submitSelectCourse()` / `batchSelectCourses()` / 抢课系列函数 — 真实选课与抢课（本任务不新增调用）
- `fetchPlans()` / `createPlan()` / `ensureDefaultPlan()` / `fetchPlan()` / `renamePlan()` / `deletePlan()` / `duplicatePlan()` — 计划 CRUD
- `addPlanItem()` / `removePlanItem()` / `patchPlanItem()` — 课程项增删与锁定/必选
- `fetchPlanSettings()` / `updatePlanSettings()` — 计划设置读写
- `fetchPlanAnalysis()` — GET /api/plans/{id}/analysis
- `fetchPlanSelectPreflight(planId)` — GET /api/plans/{id}/select-preflight，只读预检

## 任务 005 追加（资格/强选）

- `PlanSettings` 增加 `my_major`、`my_grade`；`PlanItem` 增加 `department`、`restriction`、`selection_mode`、`selectable`、`select_reasons`、`forced`。
- 新增 `PlanItemEligibility`；`PlanAnalysis` 增加 `items`；`addPlanItem` 增加 `force`；导出 `ApiError` 供 UI 识别 422。

## 任务 006 追加（版本历史 / AI 上游 / SSE 对话）

- 版本历史：`PlanVersionSummary` 类型（`version_id`/`created_at`/`source`/`label`/`item_count`/`total_credit`）与 `fetchPlanVersions()`、`restorePlanVersion()`。
- AI 上游：`AiProvider`、`AiProviderCreate`、`AiProviderUpdate`、`AiProviderTestRequest`、`AiProviderTestResult` 类型，以及 `fetchAiProviders()`、`createAiProvider()`、`updateAiProvider()`、`deleteAiProvider()`、`activateAiProvider()`、`testAiProvider()`；列表只含 `has_api_key`。
- 对话：`streamAiChat()`、`answerAiQuestion()`、`resetAiConversation()` 与事件数据类型 `AiStartData`/`AiDeltaData`/`AiToolCallData`/`AiToolResultData`/`AiAskUserData`/`AiDoneData`/`AiErrorData`、`AiAskUserOption`、`AskUserAnswer`（`option_ids`/`text`/`discuss`）。
- `streamSse()` 用 `fetch` + `ReadableStream` 手写解析 `text/event-stream`（兼容 `\r?\n`），支持 POST body 与 `AbortSignal`，不新增依赖，也不套用 15s 超时；401 仍跳登录页。

## 审查修复（s5）

- `patchPlanItem` 的 patch 类型增加 `forced`。

## 任务 007 s1（基本要求与预制类型）

- `PlanSettings` 同步新增 `campus`、`expected_credits`、`expected_course_count`、`required_courses`、`preferred_tags`、`avoid_tags`、`interest_directions`、`disinterest_directions`、`extra_notes`、`campus_transfer_minutes`。
- `PlanItem` 增加 `course_property`、`prefab`，并补齐后端的 `course_category`、`course_category2`。
- `patchPlanItem` 的 patch 类型增加 `prefab`。本阶段只同步类型，不改页面 UI。

## 任务 007 s5（一键选课预检类型）

- 新增 `SelectPreflightItem`（`course_code`/`seq_code`/`name`/`reasons`）与 `SelectPreflightResult`（`candidates`/`skipped`/`failed`），与后端 s4 契约一致。
- 新增 `fetchPlanSelectPreflight(planId)`，调用只读端点 `GET /api/plans/{id}/select-preflight`；真实提交仍复用既有 `batchSelectCourses()` 与 `fetchSelectCaptcha()`，本阶段不新增后端端点。

## 被依赖

<!-- 无已知消费者 -->

