# tests/test_plans_api.py

## 功能

模拟课表 API 端点测试（提案 T4 的 CRUD/设置/加课部分）。用 FastAPI TestClient 挂载 `plans.router` 与 SessionMiddleware，存储指向临时目录；通过 monkeypatch 视为已登录并替换教务客户端，加课解析函数被 mock。覆盖计划 CRUD、404、`X-Client-Id` 隔离、设置读取（含静态路由不被 `/plans/{plan_id}` 吞掉）与保存、加课成功/重复 409/未知 422/删除与锁定更新/空字段 400、向不存在计划加课 404，以及 `ensure-default` 幂等。

## 关系

### 调用 / 引用

- `routers/plans.py` — 被测路由
- `plans/store.py` — 真实持久化（临时目录）
- `config.py` — 临时改写 `plan_store_dir`
- `fastapi.testclient.TestClient`、`starlette.middleware.sessions.SessionMiddleware`
- `unittest.mock` — patch `is_logged_in`、`client_manager.get_or_create`、`resolve_plan_item`、`fetch_user_schedule`

## 关键词

### 类

- `PlansApiTestBase` — 测试应用、临时存储与登录 mock
- `TestPlanApiCrud` — 计划 CRUD 与隔离
- `TestPlanSettingsApi` — 设置读写与路由顺序
- `TestPlanItemsApi` — 加课错误码与课程项更新
- `TestEnsureDefaultApi` — 首次预置幂等

## 任务 005 追加（资格/强选）

- 新增 `test_ineligible_requires_force`：不可选返回 422；`force=true` 成功并记录 `forced/selectable/reasons`；未知课程即使 force 仍 422。
- 原 CRUD 用例的课程补 `capacity/remaining`，避免被资格判定拦截。

## 审查修复（s5）

- 新增 `test_settings_change_updates_plan_detail_eligibility`：改专业后 GET 计划详情资格同步更新。
- 新增 `test_forced_can_be_revoked`：PATCH `forced=false` 清除强制，分析概率回到 0。

## 被依赖

<!-- 无已知消费者 -->

