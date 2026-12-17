# 选课工具/server/src/plans/tools.ts

## 功能

计划通用工具服务层（任务 012 s6，任务 011 s2 增加恒定只读守卫与新服务方法，任务 018 s3 增加人数刷新与课程同步），移植原 Python `plans/tools.py`：

- `PlanTools` 类，依赖注入 `PlanStore`、课程解析 `resolvePlanItem`、课表获取 `scheduleItems`、课程目录 `fetchAvailableCourses`、课程缓存 `courseCache`（默认进程级 `courseCache`）、人数刷新实现 `refreshEnrollments`（默认 scraper 并发刷新）、可选 `ConstantManager`，测试可全量 mock，不访问真实教务。
- 人数刷新与同步（任务 018）：`enrollmentFreshness(mode)` 读取 `enrollmentsUpdatedAt` 并按 12 小时判定 `stale`（缺失/未知为 `true`）；`refreshEnrollments(client, mode, courseCodes?)` 只刷新指定模式缓存中的课程（可按 `课程号` 或 `课程号/课序号` 过滤），调用并发刷新后就地写回缓存并用 `updateEnrollments` 更新新鲜度，返回 `{mode, updated, failed, total, updated_at, stale}` 裁剪摘要；`syncCourses(client, mode, refresh=true)` 先抓取课程列表（关闭内层自动刷新）再按需刷新全部人数，只返回计数与新鲜度、不回传课程列表。两者均只读教务（viewXkCount/courseList）且不触发真实选课。
- **恒定只读守卫** `assertAiCanWrite(plan, source, item?)`：非 `source="ai"` 放行；AI 拒绝写 `kind="constant"` 的课表；AI 拒绝触碰 `item.constant=true` 的课程项。违反时抛 `ConstantReadOnlyError`（可读中文），由 Agent 转为 `{error}`。
- 查询：`searchCourses` 叠加星期/节次/学分/余量/分页过滤；任务 013 `matchesQuery` 增加课程位置过滤（`slots` 非空时，课程每个 time_slot 覆盖的每个节次都必须命中选中 `(weekday, period)` 集合，完全落在格内才匹配，且与既有星期/节次/学分/余量过滤叠加）；`previewAdd` 只读评估；`selectPreflight` 纯只读预检。
- 写操作：`addItems`、`removeItems`、`replaceItem`、`patchItem` 均接入守卫：
  - `addItems`：恒定方案整体拒绝；`replace=true` 且计划含恒定课程拒绝；解析出的课程命中恒定课表键集合或 `constant=true` 拒绝；
  - `removeItems`：任一命中项为恒定课程拒绝；
  - `replaceItem`：旧项或新项为恒定课程（含恒定课表键）拒绝；
  - `patchItem`：目标项为恒定课程拒绝。
- 计划：`listPlans`/`getPlan`/`createPlan`/`duplicatePlan`；`createPlan` 支持 `options.kind`（默认 candidate，Agent 新建为 temporary）并透传 store 第 6 参；`duplicatePlan` 对 AI 拒绝恒定源方案。
- 恒定/临时/类型：`getConstantSummary`、`constantStatus`、`bootstrapConstant`、`syncConstant`、`cleanupTemporaryPlans`、`setPlanKind`（AI 拒绝恒定方案）。
- 优化：`optimizePlan` 先对 plan 守卫；`pinned` 加入 `item.constant`，写回保留恒定课程、计入约束占用并在 notes 说明；`apply=true` 且可行时版本化写回。
- 版本：`restoreVersion` 为 AI 时先守卫 plan，并检查当前计划与目标版本快照，任一项 `constant` 即拒绝回滚。
- 错误：`LoginRequiredError`、`CourseResolutionError`、`IneligibleItemError`、`ConstantReadOnlyError`；重复课程复用 `PlanStore` 的 `DuplicateItemError`。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/store.ts` — 计划持久化、恒定单例、临时清理、类型修改与错误类型。
- `选课工具/server/src/plans/constant.ts` — `ConstantManager`（状态/建立/同步）。
- `选课工具/server/src/plans/{analysis,courseResolver,eligibility,metrics,optimizer,weeks}.ts` — 分析、解析、资格、指标、优化与周次。
- `选课工具/server/src/scraper/courses.ts` — 课程目录查询、并发 `refreshEnrollments` 与 `ScraperClient`。
- `选课工具/server/src/cache/cacheManager.ts` — 课程缓存、`enrollmentsUpdatedAt`、`getEnrollmentsUpdatedAt`、`isEnrollmentStale`、`updateEnrollments`。
- `选课工具/server/src/config.ts` — `enrollmentRefreshConcurrency`、`enrollmentStaleSeconds`。
- `选课工具/server/src/models/schemas.ts` — 计划/查询/优化/预检/恒定契约。

### 被导入

- `选课工具/server/src/routers/plans.ts` — 计划路由的服务层。
- `选课工具/server/src/ai/agent.ts` — AI 工具 handler 复用同一服务类。
- `选课工具/server/tests/plans.tools.test.ts` — 查询/预览/批量/预检、恒定只读与人数刷新/课程同步用例。

## 关键词

### 导出

- `PlanTools`、`PlanToolsDeps`、`WriteOptions`（含 `kind`）
- `LoginRequiredError`、`CourseResolutionError`、`IneligibleItemError`、`ConstantReadOnlyError`
- 类型 `ResolvePlanItemFn` / `ScheduleItemsFn` / `FetchAvailableCoursesFn` / `RefreshEnrollmentsFn`

### 规则

- 先校验后单次原子写 / 无真实选课入口 / force 只跳过资格 / 预检纯只读 / AI 恒定只读 / 优化保留 pinned 与恒定课程 / apply 版本化写回 / 人数刷新只读教务并写缓存 / 工具结果裁剪为计数摘要 / 12 小时新鲜度

## 被依赖

<!-- 无已知消费者 -->

