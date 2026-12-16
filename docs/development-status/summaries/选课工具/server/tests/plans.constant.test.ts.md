# 选课工具/server/tests/plans.constant.test.ts

## 功能

`plans/constant.ts` 的 Vitest 用例（任务 011 s1），用注入的 mock `scheduleItems` 与系统临时目录中的 `PlanStore`，不访问真实教务：

- 未登录时 `bootstrap` / `sync` 抛出 `ConstantLoginRequiredError`。
- 以教务课表建立恒定课表，课程标记恒定；重复建立幂等（同一 ID、不重复课程）。
- 教务课表为空时不创建空表；已有空恒定课表再次建立时被填充而非新建。
- `status` 返回缺失课程；`dismissUpdate` 后本会话 `dismissed=true`；空表时 `needs_bootstrap` 提示，`dismissBootstrap` 后不再提示；未登录 `schedule_available=false` 且不提示建立。
- 只减不增同步移除缺失课程并保留其余；不新增课程；抓取失败抛 `ConstantScheduleError` 且不写数据，状态降级为 `schedule_available=false`。
- 会话内存状态按进程重置：新 `ConstantManager` 实例不继承旧的忽略状态。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/constant.ts` — 被测模块。
- `选课工具/server/src/plans/store.ts` — 临时目录中的真实存储。
- `选课工具/server/src/models/schemas.ts` — `planItemSchema` 构造课程。

## 关键词

### 用例分组

- 登录校验 / 建立幂等 / 空表 / 状态与忽略 / 只减不增 / 失败不写 / 会话隔离

## 被依赖

<!-- 无已知消费者 -->

