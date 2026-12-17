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
- `pages/LoginPage.tsx` — 调用 `checkLoginStatus()`、`submitLogin()`（凭据经 `utils/credentialStore.ts` 间接调用本模块）
- `utils/credentialStore.ts` — 调用 `fetchCredentials()`、`resolveCredential()`、`saveCredential()`、`removeCredential()`、`clearCredentials()`
- `pages/PlansPage.tsx` — 通过 hooks 间接使用计划接口
- `hooks/useRatings.ts` — 调用评价状态、搜索、详情与批量解析接口
- `components/RatingDrawer.tsx` — 调用 `resolveRatings` 并使用教师/课程详情类型
- `pages/RatingsPage.tsx` — 使用教师/课程搜索与汇总类型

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
- `PlanSeries` / `PlanSeriesResponse` — 周序列（日 × 时段 × 统计量）与响应（`weeks` + `series`）；满课概率值为 0–1
- `EnsureDefaultResult` — `{created: boolean, plan: Plan | null}`
- `PlanItemSource` — `'catalog' | 'schedule' | 'manual'`
- `SelectPreflightItem` / `SelectPreflightResult` — 一键选课只读预检的逐门条目与候选/跳过/失败三组清单
- `CredentialMeta` / `ResolvedCredential` — 凭据元信息（不含密码）与解析结果（仅填充用）
- `StorageInfo` / `StorageOpenResult` / `StorageClearResult` — 数据目录路径、打开与清空结果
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
- `fetchPlanSeries()` — GET /api/plans/{id}/series（需登录，401 不跳转）
- `fetchPlanSelectPreflight(planId)` — GET /api/plans/{id}/select-preflight，只读预检
- `fetchCredentials()` / `resolveCredential()` / `saveCredential()` / `removeCredential()` / `clearCredentials()` — 本地凭据
- `fetchStorageInfo()` / `openDataDir()` / `clearLocalData()` — 本地数据目录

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

## 任务 010 s5（计划周序列）

- 新增周序列类型 `PlanSeries`（`day`/`period`/`metric`/`unit`/`values`）与 `PlanSeriesResponse`（`plan_id`/`weeks`/`series`），以及 `PlanSeriesDay`/`PlanSeriesPeriod`/`PlanSeriesMetric`。
- 新增 `fetchPlanSeries(planId)`，调用只读 `GET /api/plans/{id}/series`；该端点需登录，401 时不跳转登录页，由计划页优雅降级。
- `request()` 增加可选第三参数 `RequestBehavior.redirectOn401`（默认 `true`，保持既有 401 跳转语义）；上述序列请求传 `false`。

## 任务 010 s9（教师评价库）

- 新增评价类型：`RatingsStatus`/`RatingsCounts`、`RatingsDistributions`、`TeacherRatingSummary`/`CourseRatingSummary`、`TeacherRatingCourse`、`RatingEvaluation`/`RatingEvaluationPage`、`TeacherRatingDetail`/`CourseRatingDetail`、`RatingsTeacherSearchResult`/`RatingsCourseSearchResult`、`RatingsResolveRequest`/`RatingsMatchInfo`/`RatingsResolved`、`RatingsResolveBatchItem`/`RatingsResolveBatchItemResult`/`RatingsResolveBatchResult`。
- 新增函数：`fetchRatingsStatus`、`importRatings`（multipart，不设 JSON Content-Type）、`toggleRatings`、`deleteRatings`、`searchRatingTeachers`、`fetchTeacherRatingDetail`、`searchRatingCourses`、`fetchCourseRatingDetail`、`resolveRatings`、`resolveRatingsBatch`；`key` 含 `|` 统一走查询参数。
- `RequestBehavior` 增加 `jsonContentType`（默认 true，multipart 传 false）与 `timeoutMs`（默认 15s，导入放宽到 120s）。
- 所有评价函数不携带 API Key，不返回原始 zip/jsonl 或评价者身份。

## 任务 012 s10（网络设置）

- 新增 `NetworkSettings` 类型（`{ lanAccess: boolean }`）与 `fetchNetworkSettings()`（GET `/api/settings/network`）、`updateNetworkSettings(lanAccess)`（PUT 同路径，body `{lanAccess}`）。
- 保持既有函数与 401 语义不变；网络设置请求同样经 `request()` 附加 `X-Client-Id`。

## 任务 011 s3（计划类型与恒定课表数据层）

- 新增 `PlanKind`（`temporary`/`candidate`/`constant`）与 `EditablePlanKind`（仅临时⇄候选）；`Plan.kind`、`PlanSummary.kind`、`PlanItem.constant` 以可选字段同步，旧数据缺失时分别按 `candidate` / `false` 兜底。
- 新增类型 `ConstantMissingCourse`、`ConstantPlanStatus`、`ConstantPlanBootstrapResult`、`ConstantPlanSyncResult`、`CleanupTemporaryResult`、`PlanKindUpdate`、`DismissResult`。
- 新增函数：`fetchConstantPlanSummary()`（GET `/api/plans/constant`，可为 `null`）、`fetchConstantPlanStatus()`（GET `/api/plans/constant/status`）、`bootstrapConstantPlan()`、`dismissConstantUpdate()`、`dismissConstantBootstrap()`、`syncConstantPlan()`、`cleanupTemporaryPlans()`、`updatePlanKind(planId, kind)`。
- 恒定摘要/状态查询传 `redirectOn401=false`，未登录时不触发全局跳转；其余请求保持既有 401 语义。
- `createPlan(name, fromSchedule?)` 不再默认发送 `from_schedule`，仅在旧调用方显式传 `true` 时保留该字段；服务端会忽略。

## 任务 011 s5（启动状态接口）

- 新增 `IntroStatus` 类型（`{show: boolean}`）与 `fetchIntroStatus()`，调用 `GET /api/intro/status`。
- 端点按 `X-Client-Id` 在 Node 进程内存记录首次展示，同一进程后续返回 `show=false`；前端只应在 App 挂载时请求一次（见 `hooks/useIntro.ts` 的模块级 Promise 缓存）。

## 任务 013 s2（本地凭据与数据目录）

- 新增类型：`CredentialMeta`（`username` + ISO 8601 `lastUsedAt`）、`CredentialListData`、`ResolvedCredential`（唯一含密码的响应）、`StorageInfo`、`StorageOpenResult`、`StorageClearResult`。
- 新增函数：`fetchCredentials()`、`resolveCredential(username)`、`saveCredential(username,password)`、`removeCredential(username)`、`clearCredentials()`、`fetchStorageInfo()`、`openDataDir()`、`clearLocalData()`；均解包后端 `{success,data}`。
- 无请求体的保存类端点（清空凭据、打开/清空数据目录）显式发送 `{}`，避免空 body 触发 JSON 解析错误；`request()` 的 Content-Type 行为本阶段不变（空 body 修复属 s3）。
- 既有函数与 401 语义保持不变。

## 任务 013 s3（空 body 请求修复）

- `request()` 仅在 `options?.body` 存在（非 `undefined`/`null`）时才附加 `Content-Type: application/json`；无 body 的 POST/PATCH/DELETE 不再发送该头，修复恒定课表建立/同步/忽略、`ensure-default`、`duplicate`、`cleanup`、抢课等全部空 body 请求被 Fastify 以 `Body cannot be empty...` 400 拒绝的问题。
- multipart 上传仍由 `jsonContentType: false` 抑制该头（浏览器写入 boundary）；带 body 的 JSON 请求的 header 与解析行为不变。
- 既有的凭据/数据目录封装（显式 `{}`）未改动。

## 任务 018 s2（长超时与批量人数刷新）

- 新增导出常量 `LONG_TIMEOUT_MS = 300000`（全量抓取/人数刷新长请求超时）与 `REFRESH_ENROLLMENTS_BATCH_SIZE = 500`。
- `fetchCourses(filter?, { timeoutMs? })` 支持显式超时，全量逐页获取传 300 秒；其他调用不传时仍为默认 15 秒。
- `refreshEnrollments(courses, { signal?, timeoutMs? })` 改为选项参数，默认 300 秒超时；`RefreshResult` 增加可选 `updated`/`failed`/`updated_at`，与后端刷新统计一致。
- 新增 `refreshEnrollmentsInBatches(courses, options?)`：按 500 门/批顺序调用，`onProgress` 汇报 `processed/total/batch/batches`，`onBatch` 逐批交付成功结果；单批网络/服务端失败计入 `failedBatches` 与 `failed`，不阻断后续批次；返回 `{updates, updated, failed, batches, failedBatches, updated_at}`。
- 新增 `RefreshEnrollmentsProgress`、`RefreshEnrollmentsBatchSummary`、`RefreshEnrollmentsBatchOptions` 类型。

## 被依赖

<!-- 无已知消费者 -->

