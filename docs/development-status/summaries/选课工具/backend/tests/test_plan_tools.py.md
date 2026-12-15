# tests/test_plan_tools.py

## 功能

工具服务层与新增端点测试（任务 006 s1）。网络调用全部 monkeypatch，存储指向临时目录。

- 查询：`search_courses` 的星期、节次范围、学分、余量、分页过滤与紧凑摘要字段。
- 预览：冲突检出、可选性与加入后指标。
- 批量：加课/重复 409 等价、未登录、未知课程、不可选需 force、`replace` 全量替换、批量删除、替换单门、指标计算。
- 端点：预览 200/422/404，批量加课与重复，未知课程，批量删除 200/404，替换，指标（含 `week` 查询），优化返回候选，优化 404；任务 006 s4 起 `apply=true` 断言已写回计划（版本化替换）并可在计划详情看到选中课程。

## 关系

### 调用 / 引用

- `plans/tools.py` — 被测服务层
- `plans/store.py`、`routers/plans.py`
- `models/schemas.py` — 构造契约模型
- `config.py` — 临时改写 `plan_store_dir`
- `unittest.mock` — patch `fetch_available_courses`、`resolve_plan_item`、`is_logged_in`、`client_manager.get_or_create`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestSearchCourses` — 查询过滤与摘要
- `TestPreview` — 只读预览
- `TestBatchOperations` — 服务层批量与替换
- `TestToolsEndpoints` — 新增 HTTP 端点
- `TestSelectPreflight` / `TestSelectPreflightEndpoint` — 一键选课只读预检（任务 007 s4）

### 辅助

- `make_item` / `slot` / `make_plan` / `resolver` / `make_app`
- `StoreTestBase` / `PlansToolsApiBase` — 临时存储与登录 mock

## 被依赖

<!-- 无已知消费者 -->


## 审查收尾（s6）

- 新增 `test_optimize_preserves_pinned_items`：锁定课程在优化写回后仍保留。

## 任务 007 s4（一键选课预检）

- 新增 `schedule_item` 辅助与 `TestSelectPreflight`：覆盖已选课程按课程号跳过、与当前课表冲突、
  候选间冲突（先到先得）、空计划、余量为 0 与未登录抛错。
- 新增 `TestSelectPreflightEndpoint`：断言三组清单、401/404/502、空计划响应；并在请求中 patch
  `routers.courses.select_course` / `select_courses_batch`，断言预检未调用任何真实选课端点。
