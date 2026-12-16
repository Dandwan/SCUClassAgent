# 选课工具/server/src/routers/plans.ts

## 功能

计划 API 路由（任务 012 s6，任务 011 s2 扩充恒定课表/临时清理/类型修改），Fastify 插件：

- 计划：`GET/POST /plans`、`POST /plans/ensure-default`、`GET/PUT /plans/settings`、`GET/PATCH/DELETE /plans/{plan_id}`、`POST /plans/{plan_id}/duplicate`。`GET /plans` 继续排除恒定课表；`POST /plans` 忽略 `from_schedule`，直接由 store 新建候选方案并自动带入恒定课程。
- 恒定课表（静态路径声明在 `/plans/{plan_id}` 之前）：`GET /plans/constant`（摘要，未建立为 `null`）、`POST /plans/constant/from-schedule`（需登录、幂等）、`GET /plans/constant/status`（未登录传 `null` client，返回 `schedule_available=false` 而非 401/500）、`POST /plans/constant/dismiss-update`、`POST /plans/constant/dismiss-bootstrap`、`POST /plans/constant/sync`（需登录、只减不增、失败不写）。
- 临时清理：`POST /plans/cleanup-temporary` 返回 `{deleted, plan_ids}`，只删 `kind=temporary`。
- 类型修改：`PATCH /plans/{plan_id}/kind`，body 用 `planKindUpdateRequestSchema`（仅 temporary/candidate）；计划不存在 404，恒定课表 400 可读错误。
- 课程项：`POST /plans/{plan_id}/items`、`DELETE/PATCH /plans/{plan_id}/items/{course_code}/{seq_code}`。
- 工具：`POST .../preview`、`POST .../items/batch`、`POST .../items/remove-batch`、`POST .../items/replace`、`GET .../metrics`、`GET .../select-preflight`、`POST .../optimize`。
- 分析/统计：`GET .../analysis`（异步分片分析，不阻塞）、`GET .../series`（需登录，只读）。
- 版本：`GET .../versions`、`POST .../versions/{version_id}/restore`。
- 客户端标识：复用 `lib/clientId.ts`，合法 `X-Client-Id` 优先，否则回退签名 `sid`；所有返回 Plan 的端点按当前设置重算资格且不落盘。
- 恒定课表生命周期由本 app 实例唯一的 `ConstantManager` 处理，可通过 `PlanRoutesOptions.constantManager` 注入 mock；默认用 store + `scheduleItems` 创建。
- 错误语义：400 空 patch/非法维度/恒定方案改类型、401 需登录、404 计划/课程项/版本不存在、409 重复课程、422 未知课程或不可选、502 教务数据失败；响应统一 `{success,data,error}`。
- 依赖通过 `PlanRoutesOptions` 注入 store、会话管理器、解析/课表/课程目录函数、恒定管理器与 `analysisIterations`，测试无需访问真实教务。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/clientId.ts` — `clientIdFromRequest`。
- `选课工具/server/src/plans/constant.ts` — `ConstantManager`、登录/课表错误。
- `选课工具/server/src/plans/tools.ts` — `PlanTools` 服务与错误类型。
- `选课工具/server/src/plans/store.ts` — 计划持久化、恒定摘要、临时清理与类型修改。
- `选课工具/server/src/plans/{courseResolver,eligibility,series}.ts` — 解析、资格重算与周序列。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器。
- `选课工具/server/src/routers/proxy.ts` — `ensureSessionId`。
- `选课工具/server/src/scraper/{courses,schedule}.ts` — 课程目录与课表。
- `选课工具/server/src/models/schemas.ts` — 请求体 zod 校验。

### 被导入

- `选课工具/server/src/app.ts` — `createApp` 以 `/api` 注册。
- `选课工具/server/tests/routers.plans.test.ts` — CRUD/设置/课程项/恒定/临时清理/类型修改/分析/周序列/工具/版本/预检端点用例。

## 关键词

### 导出

- `plansRoutes` — `FastifyPluginAsync<PlanRoutesOptions>`
- `PlanRoutesOptions`（含 `constantManager`）、`PlansSessionManager`、`FetchScheduleFn`

### 规则

- 静态路径优先 / 恒定需登录建立与同步 / status 未登录不报错 / 只减不增 / 临时清理只删临时 / 类型仅临时⇄候选 / 所有 Plan 响应重算资格 / 依赖注入可测

## 被依赖

<!-- 无已知消费者 -->

