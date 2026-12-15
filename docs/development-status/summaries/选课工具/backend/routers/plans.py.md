# routers/plans.py

## 功能

模拟课表 API 路由，统一挂在 `/api` 下，响应沿用 `{success, data, error}`。提供：

- `GET /plans` — 计划摘要列表
- `POST /plans` — 新建计划（`from_schedule` 可用真实课表预置）
- `POST /plans/ensure-default` — 幂等预置「当前课表」，返回 `{created, plan}`
- `GET /plans/settings` / `PUT /plans/settings` — 设置读写
- `GET /plans/{plan_id}` — 计划详情
- `PATCH /plans/{plan_id}` — 重命名
- `DELETE /plans/{plan_id}` — 删除，返回 `{deleted: true}`
- `POST /plans/{plan_id}/duplicate` — 复制
- `POST /plans/{plan_id}/items` — 加课（重复 409、未知课程 422）
- `DELETE /plans/{plan_id}/items/{course_code}/{seq_code}` — 删课
- `PATCH /plans/{plan_id}/items/{course_code}/{seq_code}` — 更新 locked/required
- `GET /plans/{plan_id}/analysis` — 计划分析（确定性蒙特卡洛，线程池执行）

静态路径 `/plans/settings`、`/plans/ensure-default` 声明在 `/plans/{plan_id}` 之前，避免被动态段吞掉。错误码：400 无更新字段/迭代次数越界，401 需登录（涉及教务数据），404 计划/课程项不存在，409 重复课程，422 未知课程，502 教务获取失败。分析端点只读计划与设置，不访问教务。

## 关系

### 调用 / 引用

- `models/schemas.py` — 使用 `PlanCreateRequest`、`PlanRenameRequest`、`PlanItemAddRequest`、`PlanItemPatchRequest`、`PlanSettings`
- `plans/store.py` — 全部计划 CRUD/设置/预置与客户端标识
- `plans/analysis.py` — 分析端点调用 `analyze_plan`
- `plans/course_resolver.py` — 调用 `resolve_plan_item`、`schedule_items`
- `config.py` — 读取 `plan_analysis_iterations`
- `proxy/session.py` — `is_logged_in`、`client_manager`
- `starlette.concurrency` — `run_in_threadpool`

### 被导入

- `main.py` — 挂载 `plans.router`（prefix="/api"）
- `tests/test_plans_api.py`、`tests/test_analysis.py` — 直接挂载 router 做端点测试

## 关键词

### 函数

- `list_plans(request)` — GET /plans
- `create_plan(request, body)` — POST /plans（from_schedule 需登录）
- `ensure_default_plan(request)` — POST /plans/ensure-default
- `get_plan_settings(request)` / `update_plan_settings(request, body)` — GET/PUT /plans/settings
- `get_plan` / `rename_plan` / `delete_plan` / `duplicate_plan` — 计划级操作
- `get_plan_analysis(request, plan_id)` — GET /plans/{id}/analysis，读取计划与设置后在线程池调用 `analyze_plan`
- `add_plan_item` / `remove_plan_item` / `patch_plan_item` — 课程项操作
- `_error(status_code, message)` / `_ok(data)` — 统一响应包装
- `_get_logged_in_client(request)` — 返回已登录教务客户端或 None

## 任务 005 追加（资格/强选）

- `POST /plans/{id}/items` 支持 `force`：未强制且不可选返回 422 并列出原因；强制仍要求课程存在。
- 加课时调用 `eligibility.evaluate_item`，把资格与原因写入 `PlanItem`。

## 审查修复（s5）

- 新增 `_with_current_eligibility(plan, client_id)`：所有返回 Plan 的端点按当前设置重算资格，保证计划详情与分析一致。
- PATCH 课程项支持 `forced`，可撤销强制；校验至少一个可更新字段。
