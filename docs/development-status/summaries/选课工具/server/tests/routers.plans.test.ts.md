# 选课工具/server/tests/routers.plans.test.ts

## 功能

计划路由的 Fastify `inject` 用例（任务 012 s6），注入临时 `PlanStore`、mock 会话管理器与 mock 解析/课表/课程目录/课表获取函数，不访问真实教务：

- 计划 CRUD、404、客户端隔离、`from_schedule` 仅预制课程。
- 设置默认 12 节与基本要求、保存往返。
- 课程项：加课/重复 409/未知 422/patch/空 patch 400/删课与 404；不可选需 force；设置变更后详情重算资格（软提示）；强选撤销影响分析概率；缺失计划 404。
- `ensure-default` 幂等创建「当前课表」。
- 版本列表/回滚且详情不含 history；缺失计划/版本 404。
- 分析端点结构、迭代次数与可复现；缺失 404。
- 周序列全组合 96 条、维度过滤、401/404/400、不写计划。
- 工具端点：预览、批量增删/替换、指标按周、优化（不写回/apply 版本化/保留 pinned/缺失 404）。
- 一键选课预检三组清单、401、404、502 与空计划。
- 用例同时补齐 s4 留待的 `TestVersionApi`、`TestAnalysisApi`、`TestSeriesApi`。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/plans.ts` — 被测路由。
- `选课工具/server/src/app.ts` — 基础 Fastify 应用与统一错误处理。
- `选课工具/server/src/plans/store.ts` / `tools.ts` — 存储与依赖类型。
- `选课工具/server/src/models/schemas.ts` — 计划/课程构造。

## 关键词

### 用例分组

- CRUD / 设置 / 课程项 / ensure-default / 版本 / 分析 / 周序列 / 工具 / 优化 / 预检
