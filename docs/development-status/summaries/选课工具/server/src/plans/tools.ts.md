# 选课工具/server/src/plans/tools.ts

## 功能

计划通用工具服务层（任务 012 s6），移植原 Python `plans/tools.py`：

- `PlanTools` 类，依赖注入 `PlanStore`、课程解析 `resolvePlanItem`、课表获取 `scheduleItems`、课程目录 `fetchAvailableCourses`，测试可全量 mock，不访问真实教务。
- 查询：`searchCourses(client, query)` 叠加星期/节次范围/学分/余量/分页过滤，返回紧凑摘要。
- 预览：`previewAdd(plan, item, settings)` 只读评估可选性、原因、与计划内冲突和加入后指标。
- 预检：`selectPreflight(clientId, planId, client)` 纯只读，按课程号跳过当前课表已有课程，冲突覆盖候选与课表、候选与候选两类，返回 candidates/skipped/failed。
- 写操作：`addItems`（先解析+资格校验再单次原子写；`replace=true` 整体替换）、`removeItems`、`replaceItem`、`patchItem`，均支持 `source`/`label`（AI s9 预留）。
- 计划：`listPlans`/`getPlan`/`createPlan`/`duplicatePlan`；`planMetrics` 先按当前设置重算资格；`analyzePlan` 直接 `await` 分片分析（不阻塞事件循环）。
- 优化：`optimizePlan` 取 free 目录候选、排除余量为 0 与资格不符、保留 `locked/required/forced` 课程并扣减早/晚课与学分约束；`apply=true` 且可行时经 store 版本化写回（单次快照、可回滚），不可行/无选中不写回并说明原因。
- 版本：`listVersions`/`getVersion`/`restoreVersion`。
- 错误：`LoginRequiredError`、`CourseResolutionError`、`IneligibleItemError`（可读中文，含 force 提示）；重复课程复用 `PlanStore` 的 `DuplicateItemError`。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/store.ts` — 计划持久化、版本与错误类型。
- `选课工具/server/src/plans/{analysis,courseResolver,eligibility,metrics,optimizer,weeks}.ts` — 分析、解析、资格、指标、优化与周次。
- `选课工具/server/src/scraper/courses.ts` — 课程目录查询与 `ScraperClient`。
- `选课工具/server/src/models/schemas.ts` — 计划/查询/优化/预检契约。

### 被导入

- `选课工具/server/src/routers/plans.ts` — 计划路由的服务层。
- 后续 AI Agent 工具注册表（s9）复用同一服务类。
- `选课工具/server/tests/plans.tools.test.ts` — 查询/预览/批量/预检服务层用例。

## 关键词

### 导出

- `PlanTools`、`PlanToolsDeps`、`WriteOptions`
- `LoginRequiredError`、`CourseResolutionError`、`IneligibleItemError`
- 类型 `ResolvePlanItemFn` / `ScheduleItemsFn` / `FetchAvailableCoursesFn`

### 规则

- 先校验后单次原子写 / 无真实选课入口 / force 只跳过资格 / 预检纯只读 / 优化保留 pinned / apply 版本化写回
