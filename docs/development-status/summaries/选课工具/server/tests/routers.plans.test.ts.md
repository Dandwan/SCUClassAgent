# 选课工具/server/tests/routers.plans.test.ts

## 功能

计划路由的 Fastify `inject` 用例（任务 012 s6，任务 011 s1/s2 扩充恒定课表 API），注入临时 `PlanStore`、mock 会话管理器与 mock 解析/课表/课程目录/课表获取函数，不访问真实教务：

- 计划 CRUD、404、客户端隔离；新建方案自动带入恒定课程且忽略 `from_schedule`（不再按 prefab 过滤）。
- 设置默认 12 节与基本要求、保存往返。
- 课程项：加课/重复 409/未知 422/patch/空 patch 400/删课与 404；不可选需 force；设置变更后详情重算资格；强选撤销影响分析概率；缺失计划 404。
- `ensure-default` 已停用：`created=false`、`plan=null` 且不新增计划。
- 恒定课表 API：未建立摘要 `null`；未登录建立 401、状态 `schedule_available=false` 且不报错；建立幂等、课程 `constant=true`、`GET /plans` 排除恒定；抓取失败建立 502 不写数据、状态可读降级；忽略更新/引导；只减不增同步（401/502 且失败不改数据）；临时清理只删临时；`PATCH /plans/{id}/kind` 临时⇄候选、缺失 404、恒定 400。
- 版本列表/回滚且详情不含 history；缺失计划/版本 404。
- 分析端点结构、迭代次数与可复现；周序列全组合、维度过滤、401/404/400、不写计划。
- 工具端点：预览、批量增删/替换、指标按周、优化（不写回/apply 版本化/保留 pinned/缺失 404）。
- 一键选课预检三组清单、401、404、502 与空计划。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/plans.ts` — 被测路由。
- `选课工具/server/src/app.ts` — 基础 Fastify 应用与统一错误处理。
- `选课工具/server/src/plans/store.ts` / `tools.ts` — 存储与依赖类型。
- `选课工具/server/src/models/schemas.ts` — 计划/课程构造。

## 关键词

### 用例分组

- CRUD / 设置 / 课程项 / ensure-default 停用 / 恒定课表 / 临时清理 / 类型修改 / 版本 / 分析 / 周序列 / 工具 / 优化 / 预检

## 被依赖

<!-- 无已知消费者 -->

