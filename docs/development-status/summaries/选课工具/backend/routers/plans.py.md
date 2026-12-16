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
- `GET /plans/{plan_id}/series` — 统计图周序列（只读、确定性，任务 010 s4）
- `POST /plans/{plan_id}/preview` — 只读预览加课影响（任务 006 s1）
- `GET /plans/{plan_id}/select-preflight` — 一键选课只读预检（任务 007 s4）
- `POST /plans/{plan_id}/items/batch` — 批量加课 / `replace` 全量替换
- `POST /plans/{plan_id}/items/remove-batch` — 批量删课
- `POST /plans/{plan_id}/items/replace` — 用一门课程替换另一门
- `GET /plans/{plan_id}/metrics` — 派生指标（可选 `week` 过滤）
- `GET /plans/{plan_id}/versions` — 版本摘要列表（最新在前，不含完整快照），任务 006 s2
- `POST /plans/{plan_id}/versions/{version_id}/restore` — 回滚到指定版本并返回重算资格后的计划
- `POST /plans/{plan_id}/optimize` — 通用约束优化（`apply` 写回依赖 s2）

静态路径 `/plans/settings`、`/plans/ensure-default` 声明在 `/plans/{plan_id}` 之前，避免被动态段吞掉。错误码：400 无更新字段/迭代次数越界，401 需登录（涉及教务数据），404 计划/课程项不存在，409 重复课程，422 未知课程，502 教务获取失败。分析端点只读计划与设置，不访问教务。

## 关系

### 调用 / 引用

- `models/schemas.py` — 使用 `PlanCreateRequest`、`PlanRenameRequest`、`PlanItemAddRequest`、`PlanItemPatchRequest`、`PlanSettings`，以及 s1 的预览/批量/替换/优化请求
- `plans/store.py` — 全部计划 CRUD/设置/预置与客户端标识
- `plans/tools.py` — 预览、批量增删改、指标与优化端点调用服务层
- `plans/analysis.py` — 分析端点调用 `analyze_plan`
- `plans/series.py` — 周序列端点调用 `build_plan_series`（任务 010 s4）
- `plans/course_resolver.py` — 调用 `resolve_plan_item`、`schedule_items`
- `config.py` — 读取 `plan_analysis_iterations`
- `proxy/session.py` — `is_logged_in`、`client_manager`
- `starlette.concurrency` — `run_in_threadpool`

### 被导入

- `main.py` — 挂载 `plans.router`（prefix="/api"）
- `tests/test_plans_api.py`、`tests/test_analysis.py`、`tests/test_plan_tools.py`、`tests/test_plan_versions.py` — 直接挂载 router 做端点测试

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

## 任务 006 追加（通用工具层，s1）

- 新增端点全部经 `plans.tools` 服务层实现，仅操作模拟计划与只读教务数据，不存在真实选课/抢课入口。
- 预览解析课程后调用 `tools.preview_add`；批量/替换沿用资格校验，返回的 Plan 继续 `_with_current_eligibility` 重算资格。
- 批量与优化端点需要登录（解析/获取候选）；离线指标端点不需要登录。
- 优化 `apply=true` 不写回计划，结果 `applied=false` 并在 `notes` 说明依赖 s2 版本历史。
- 新增函数：`preview_plan_item`、`batch_plan_items`、`batch_remove_plan_items`、`replace_plan_item`、`get_plan_metrics`、`optimize_plan`。

## 任务 007 s1（预制课程）

- `create_plan` 在 `from_schedule=true` 时只带入 `prefab=true` 的课表课程（真实课表中含「必修」的课程）；「当前课表」预置仍保留全部课程。
- `patch_plan_item` 支持并透传 `prefab`；「没有可更新字段」校验同时覆盖 `prefab`。
- 计划详情、批量与 patch 响应中的 `PlanItem` 自动携带 `course_property` 与 `prefab`。

## 任务 006 追加（计划版本历史，s2）

- 新增 `list_plan_versions`：计划不存在 404，否则返回 `PlanVersionSummary` 列表。
- 新增 `restore_plan_version`：计划/版本不存在均 404；回滚后调用 `_with_current_eligibility` 返回计划，响应不含 history。
- 版本端点不访问教务；计划详情仍不含 history。

## 被依赖

<!-- 无已知消费者 -->

## 任务 007 s4（一键选课只读预检端点）

- 新增 `GET /plans/{plan_id}/select-preflight`（函数 `select_preflight`），声明在动态计划详情
  路由之前。需登录：未登录 401；计划不存在 404；真实课表获取失败 502；成功返回统一包装。
- 端点只转调 `tools.select_preflight`，不写计划、不调用 `/courses/select*` 或任何真实选课端点。

## 任务 010 s4（计划周序列端点）

- 新增 `GET /plans/{plan_id}/series`（函数 `get_plan_series`），声明在动态计划详情路由之前。
  需登录：未登录 401；计划不存在 404；维度取值非法 400；成功返回统一包装的 `PlanSeriesResponse`。
- 查询参数 `day`、`period`、`metric` 均可重复或逗号分隔，缺省返回全部 8×4×3 组合。
- 只读：只读取计划与设置，调用纯函数 `plans.series.build_plan_series`，不写计划、不访问教务。

