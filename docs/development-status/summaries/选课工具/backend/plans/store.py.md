# plans/store.py

## 功能

模拟课表的持久化与业务操作。按客户端隔离，把设置与计划落盘为项目外运行目录下的 JSON：

- 路径：`settings.plan_store_dir/<sha256(client_id)[:32]>.json`（默认 `~/.cache/scu-course-tool/plans`）
- 结构：`{"settings": {...}, "plans": [...]}`

关键机制：

- `get_client_id(request)` 优先读取并校验 `X-Client-Id`（`^[A-Za-z0-9_-]{8,64}$`），缺失/非法时回退浏览器会话 id；`get_session_id` 在缺失时生成并写回 session。
- 原子写：同目录临时文件 + `os.replace`，写入后 fsync。
- 并发：每个 client 一把 `asyncio.Lock`（按事件循环隔离），读改写串行化。
- 降级：JSON 损坏或模型校验失败时把文件改名为 `.corrupt-<ts>` 并回退空状态。
- 所有文件 IO 经 `starlette.concurrency.run_in_threadpool`，不阻塞事件循环。
- `ensure_default_plan` 仅在该 client 无任何计划时调用 `fetch_user_schedule` 生成「当前课表」；未登录或课表为空不写空计划，并发下再次检查以保证幂等。

## 关系

### 调用 / 引用

- `config.py` — 读取 `plan_store_dir` 与默认作息/阈值/权重
- `models/schemas.py` — 使用 `Plan`、`PlanItem`、`PlanSettings`、`PlanSummary`、`PeriodTime`、`StressWeights`
- `plans/course_resolver.py` — 调用 `schedule_course_to_item`
- `scraper/schedule.py` — `ensure_default_plan` 调用 `fetch_user_schedule`
- `starlette.concurrency` — `run_in_threadpool`

### 被导入

- `routers/plans.py` — 使用全部 CRUD/设置/预置函数与异常
- `tests/test_plan_store.py`、`tests/test_plans_api.py` — 测试存储与端点

## 关键词

### 异常

- `PlanNotFoundError` — 计划不存在
- `DuplicateItemError` — 计划内重复课程
- `ItemNotFoundError` — 课程项不存在

### 函数

- `get_session_id(request)` / `get_client_id(request)` — 客户端标识解析
- `default_settings()` — 由 config 构造 12 节默认设置
- `load_state(client_id)` / `save_state(client_id, state)` — 加锁读写内部状态
- `list_plans(client_id)` — 计划摘要列表（按 updated_at 降序）
- `get_plan(client_id, plan_id)` — 单个计划
- `create_plan(client_id, name, items=None)` — 新建计划
- `delete_plan(client_id, plan_id)` — 删除，返回是否存在
- `rename_plan(client_id, plan_id, name)` — 重命名
- `duplicate_plan(client_id, plan_id)` — 深拷贝为「<原名> 副本」
- `add_item(client_id, plan_id, item)` — 加课（重复抛 `DuplicateItemError`）
- `remove_item(client_id, plan_id, course_code, seq_code)` — 删课（缺失抛 `ItemNotFoundError`）
- `patch_item(...)` — 更新 locked/required
- `get_settings(client_id)` / `save_settings(client_id, value)` — 设置读写与归一化
- `ensure_default_plan(client_id, client=None)` — 幂等生成「当前课表」，返回 `(created, plan)`
- `_state_path(client_id)` — 哈希文件名
- `_load_state_unlocked` / `_save_state_unlocked` — 锁内读写
- `_normalize_settings(raw)` — 空 periods 填默认、按节次排序
- `_unique_schedule_items(courses)` — 真实课表按课程去重后转 PlanItem
- `_write_atomic(path, payload)` / `_read_text(path)` / `_quarantine(path)` — 线程池 IO 原语

## 审查修复（s5）

- `patch_item` 增加 `forced` 参数，可更新/清除课程项的强制标记。
