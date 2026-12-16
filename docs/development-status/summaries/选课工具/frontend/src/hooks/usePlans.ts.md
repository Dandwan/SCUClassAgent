# frontend/src/hooks/usePlans.ts

## 功能

模拟课表（计划）数据 Hook（任务 005 新增）。封装 `@tanstack/react-query` 的计划列表、详情、分析与设置查询，以及计划 CRUD、课程项增删改、设置保存等 mutation；风格沿用 `useCourses.ts`。

查询函数统一解包后端 `{success, data, error}`，失败时抛出带后端错误信息的异常。所有 mutation 成功后统一失效 `plans`、`plan`、`planAnalysis`、`planSettings` 相关 query，保证列表、课表、分析数值与设置同步刷新。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `fetchPlans`、`fetchPlan`、`fetchPlanAnalysis`、`fetchPlanSettings`、`fetchPlanVersions`、`createPlan`、`ensureDefaultPlan`、`renamePlan`、`deletePlan`、`duplicatePlan`、`addPlanItem`、`removePlanItem`、`patchPlanItem`、`updatePlanSettings`、`restorePlanVersion`
- `@tanstack/react-query` — `useQuery`、`useMutation`、`useQueryClient`

### 被导入

- `pages/PlansPage.tsx` — 提供页面全部数据与操作

## 关键词

### 查询 Hook

- `usePlans()` — 计划摘要列表（queryKey `['plans']`）
- `usePlan(planId)` — 计划详情（`['plan', planId]`，无 id 时不启用）
- `usePlanAnalysis(planId)` — 计划分析（`['planAnalysis', planId]`）
- `usePlanSeries(planId)` — 计划周序列（`['planSeries', planId]`，无 id 时不启用）
- `usePlanSettings()` — 计划设置（`['planSettings']`）
- `usePlanVersions(planId)` — 版本历史摘要列表（`['planVersions', planId]`，无 id 时不启用）

### Mutation Hook

- `useEnsureDefaultPlan()` — 首次进入幂等预置「当前课表」
- `useCreatePlan()` / `useRenamePlan()` / `useDeletePlan()` / `useDuplicatePlan()`
- `useAddPlanItem()` / `useRemovePlanItem()` / `usePatchPlanItem()`
- `useUpdatePlanSettings()`
- `useRestorePlanVersion()` — 回滚到指定版本（成功后失效计划与版本 query）

### 内部函数

- `unwrap<T>()` — 解包 `{success, data, error}` 并在失败时抛错
- `useInvalidatePlanQueries()` — 统一失效 plans/plan/planAnalysis/planSeries/planSettings/planVersions 相关 query

## 任务 005 追加（资格/强选）

- `useAddPlanItem` 的变量支持 `force`，透传到 `addPlanItem`。

## 审查修复（s5）

- `usePatchPlanItem` 的 patch 类型增加 `forced`。

## 任务 010 s5（计划周序列查询）

- 新增 `usePlanSeries(planId)` 查询（queryKey `['planSeries', planId]`，无 id 时不启用），调用 `fetchPlanSeries`。
- `useInvalidatePlanQueries` 增加失效 `['planSeries']`，计划/分析相关 mutation 后统计图数据同步刷新。

## 被依赖

<!-- 无已知消费者 -->

## 任务 007 s3

- `usePatchPlanItem` 的 patch 类型补充 `prefab`，供课程项预制开关使用；失效键无需新增。

## 任务 011 s3（恒定课表与临时清理 hooks）

- 新增查询 `useConstantPlanSummary()`（`['planConstant']`）与 `useConstantPlanStatus()`（`['planConstantStatus']`）：`retry: false`，未登录/失败时分别降级为 `null` 与空状态 `EMPTY_CONSTANT_STATUS`，不触发全局 401 跳转。
- 新增 mutation：`useBootstrapConstantPlan`、`useDismissConstantUpdate`、`useDismissConstantBootstrap`、`useSyncConstantPlan`、`useCleanupTemporaryPlans`、`useUpdatePlanKind`（仅临时⇄候选）。
- `useCreatePlan` 的 `fromSchedule` 改为可选；新字段不再默认发送。
- `useInvalidatePlanQueries` 追加失效 `['planConstant']` 与 `['planConstantStatus']`，所有 mutation 成功后统一刷新。
