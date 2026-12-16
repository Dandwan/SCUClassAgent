# 选课工具/server/src/routers/plans.ts

## 功能

计划 API 路由（任务 012 s6），对齐原 Python `routers/plans.py`，Fastify 插件：

- 计划：`GET/POST /plans`、`POST /plans/ensure-default`、`GET/PUT /plans/settings`、`GET/PATCH/DELETE /plans/{plan_id}`、`POST /plans/{plan_id}/duplicate`。
- 课程项：`POST /plans/{plan_id}/items`、`DELETE/PATCH /plans/{plan_id}/items/{course_code}/{seq_code}`。
- 工具：`POST .../preview`、`POST .../items/batch`、`POST .../items/remove-batch`、`POST .../items/replace`、`GET .../metrics`、`GET .../select-preflight`、`POST .../optimize`。
- 分析/统计：`GET .../analysis`（异步分片分析，不阻塞）、`GET .../series`（需登录，只读）。
- 版本：`GET .../versions`、`POST .../versions/{version_id}/restore`。
- 客户端标识：合法 `X-Client-Id` 优先，否则回退签名 `sid`（`ensureSessionId`）；所有返回 Plan 的端点按当前设置重算资格且不落盘。
- `from_schedule=true` 仅带入 `prefab` 课程；预检/优化/加课按会话登录返回 401。
- 错误语义：400 空 patch/非法维度、401 需登录、404 计划/课程项/版本不存在、409 重复课程、422 未知课程或不可选、502 教务数据失败；响应统一 `{success,data,error}`。
- 依赖通过 `PlanRoutesOptions` 注入 store、会话管理器、解析/课表/课程目录函数与 `analysisIterations`，测试无需访问真实教务。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/tools.ts` — `PlanTools` 服务与错误类型。
- `选课工具/server/src/plans/store.ts` — 计划持久化与版本。
- `选课工具/server/src/plans/{courseResolver,eligibility,series}.ts` — 解析、资格重算与周序列。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器。
- `选课工具/server/src/routers/proxy.ts` — `ensureSessionId`。
- `选课工具/server/src/scraper/{courses,schedule}.ts` — 课程目录与课表。
- `选课工具/server/src/models/schemas.ts` — 请求体 zod 校验。

### 被导入

- `选课工具/server/src/app.ts`（s10 装配时将注册）。
- `选课工具/server/tests/routers.plans.test.ts` — CRUD/设置/课程项/分析/周序列/工具/版本/预检端点用例。

## 关键词

### 导出

- `plansRoutes` — `FastifyPluginAsync<PlanRoutesOptions>`
- `PlanRoutesOptions`、`PlansSessionManager`、`FetchScheduleFn`

### 规则

- 静态路径优先 / 401/404/409/422/502 对齐 / 分析不阻塞 / 所有 Plan 响应重算资格 / 预检与系列只读 / 依赖注入可测
