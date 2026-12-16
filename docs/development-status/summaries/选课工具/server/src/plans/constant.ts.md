# 选课工具/server/src/plans/constant.ts

## 功能

恒定课表生命周期（任务 011 s1）。恒定课表是用户课表的基线：以教务已选课程建立，之后用户可像普通方案一样编辑，但对 Agent 只读。教务课表变化时只做「只减不增」更新。

- `ConstantManager` 依赖通过构造参数注入：`store: PlanStore` 与 `scheduleItems(client)`（路由层接入 `courseResolver.scheduleItems`），测试用 mock。
- `bootstrap(clientId, client)`：未登录抛 `ConstantLoginRequiredError`；已有非空恒定课表原样返回（幂等）；教务课表为空不创建空表；课表抓取失败抛 `ConstantScheduleError` 且不写数据；成功时按 `(course_code, seq_code)` 去重后交给 `PlanStore.createConstantPlan`，所有课程标记恒定。
- `status(clientId, client)`：返回 `exists`、`needs_bootstrap`、`schedule_available`、`missing_from_schedule`、`dismissed`。恒定课表为空且未拒绝建立、且当前已登录（能访问教务）时 `needs_bootstrap=true`；未登录或抓取失败返回可读状态（`schedule_available=false`）而非抛 500；缺失课程只统计恒定课表中已不在教务已选课程里的项。
- `sync(clientId, client)`：未登录抛 `ConstantLoginRequiredError`；抓取失败抛 `ConstantScheduleError` 且不写；计算缺失课程后调用 `PlanStore.removeConstantCourses`，绝不新增课程或改动其它方案；无缺失时不写文件。
- 会话内存状态：`dismissedUpdates` / `dismissedBootstrap` 两个按 client 的 `Set`，`dismissUpdate` / `dismissBootstrap` 记录「暂不更新/拒绝建立」，`isUpdateDismissed` / `isBootstrapDismissed` 供测试与状态查询；仅存于 Node 服务进程内存，后端重启自动清空，不落盘、不写 localStorage。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `PlanItem`、`ConstantPlanStatus`、`ConstantPlanBootstrapResult`、`ConstantPlanSyncResult`、`ConstantMissingCourse`。
- `选课工具/server/src/plans/store.ts` — `PlanStore` 恒定课表读取/建立/只减不增移除。
- `选课工具/server/src/lib/errors.ts` — `errorMessage`。

### 被依赖

- 计划路由（s2）— 恒定课表状态/建立/同步/忽略端点。
- `选课工具/server/tests/plans.constant.test.ts` — 建立/状态/同步/幂等/会话隔离用例。

## 关键词

### 导出

- `ConstantManager`、`ConstantManagerOptions`
- `ConstantLoginRequiredError`、`ConstantScheduleError`

### 规则

- 恒定单例 / 幂等建立 / 空表填充 / 只减不增 / 失败不写 / 会话语义仅内存 / 依赖注入 mock

## 被依赖

<!-- 无已知消费者 -->

