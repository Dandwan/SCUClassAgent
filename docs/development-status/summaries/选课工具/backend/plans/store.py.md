# plans/store.py

## 功能

模拟课表的持久化与业务操作。按客户端隔离，把设置与计划落盘为项目外运行目录下的 JSON：

- 路径：`settings.plan_store_dir/<sha256(client_id)[:32]>.json`（默认 `~/.cache/scu-course-tool/plans`）
- 结构：`{"settings": {...}, "plans": [...], "history": {plan_id: [PlanVersionDetail, ...]}}`

关键机制：

- `get_client_id(request)` 优先读取并校验 `X-Client-Id`（`^[A-Za-z0-9_-]{8,64}$`），缺失/非法时回退浏览器会话 id；`get_session_id` 在缺失时生成并写回 session。
- 原子写：同目录临时文件 + `os.replace`，写入后 fsync。
- 并发：每个 client 一把 `asyncio.Lock`（按事件循环隔离），读改写串行化。
- 降级：JSON 损坏或模型校验失败时把文件改名为 `.corrupt-<ts>` 并回退空状态。
- 所有文件 IO 经 `starlette.concurrency.run_in_threadpool`，不阻塞事件循环。
- `ensure_default_plan` 仅在该 client 无任何计划时调用 `fetch_user_schedule` 生成「当前课表」；未登录或课表为空不写空计划，并发下再次检查以保证幂等。
- 版本历史：每次计划变更在同一 client 锁内追加变更后的完整快照（`source` = manual/ai、`label`、`created_at`），每计划最多 `MAX_VERSIONS` 版（任务 006 s3 起由 `settings.plan_version_limit` 提供，默认 50），超限裁剪最旧；快照与计划写入合并为一次原子 `_save_state_unlocked`。历史解析宽松：单条/整段损坏只丢弃该计划历史，不影响计划主体。

## 关系

### 调用 / 引用

- `config.py` — 读取 `plan_store_dir` 与默认作息/阈值/权重
- `models/schemas.py` — 使用 `Plan`、`PlanItem`、`PlanSettings`、`PlanSummary`、`PeriodTime`、`StressWeights`、`PlanVersionDetail`、`PlanVersionSummary`
- `plans/course_resolver.py` — 调用 `schedule_course_to_item`
- `scraper/schedule.py` — `ensure_default_plan` 调用 `fetch_user_schedule`
- `starlette.concurrency` — `run_in_threadpool`

### 被导入

- `routers/plans.py` — 使用全部 CRUD/设置/预置函数、版本列表/回滚与异常
- `plans/tools.py` — 使用原子批量写入与版本函数
- `tests/test_plan_store.py`、`tests/test_plans_api.py`、`tests/test_plan_versions.py` — 测试存储、端点与版本历史

## 关键词

### 异常

- `PlanNotFoundError` — 计划不存在
- `DuplicateItemError` — 计划内重复课程
- `ItemNotFoundError` — 课程项不存在
- `VersionNotFoundError` — 计划版本不存在

### 常量

- `MAX_VERSIONS` — 每计划保留的最近版本数，取自 `settings.plan_version_limit`（默认 50）

### 函数

- `get_session_id(request)` / `get_client_id(request)` — 客户端标识解析
- `default_settings()` — 由 config 构造 12 节默认设置
- `load_state(client_id)` / `save_state(client_id, state)` — 加锁读写内部状态
- `list_plans(client_id)` — 计划摘要列表（按 updated_at 降序）
- `get_plan(client_id, plan_id)` — 单个计划
- `create_plan(client_id, name, items=None, source="manual", label="")` — 新建计划并记一条版本
- `delete_plan(client_id, plan_id)` — 删除计划及其历史，返回是否存在
- `rename_plan(client_id, plan_id, name, source="manual", label="")` — 重命名并记版本
- `duplicate_plan(client_id, plan_id, source="manual", label="")` — 深拷贝为「<原名> 副本」，新计划记一条版本
- `add_item(client_id, plan_id, item, source, label)` — 单条加课（重复抛 `DuplicateItemError`）
- `add_items(client_id, plan_id, items, replace=False, source, label)` — 原子批量加课/整体替换，单次快照
- `remove_item(..., source, label)` — 单条删课（缺失抛 `ItemNotFoundError`）
- `remove_items(client_id, plan_id, identifiers, source, label)` — 原子批量删课，单次快照
- `replace_item(client_id, plan_id, old_code, old_seq, new_item, source, label)` — 原子替换且保持位置
- `patch_item(..., locked=None, required=None, forced=None, source, label)` — 更新锁定/必选/强制
- `list_versions(client_id, plan_id)` — 版本摘要，最新在前；计划不存在抛 `PlanNotFoundError`
- `get_version(client_id, plan_id, version_id)` — 单个版本完整快照；缺失抛 `VersionNotFoundError`
- `restore_version(client_id, plan_id, version_id, source, label)` — 恢复快照并生成一条新版本
- `get_settings(client_id)` / `save_settings(client_id, value)` — 设置读写与归一化
- `ensure_default_plan(client_id, client=None)` — 幂等生成「当前课表」并记版本，返回 `(created, plan)`
- `_state_path(client_id)` — 哈希文件名
- `_load_state_unlocked` / `_save_state_unlocked` — 锁内读写
- `_parse_history(raw, plans)` — 宽松解析版本历史，损坏时丢弃该计划历史
- `_record_version(state, plan, source, label)` — 追加变更后快照并裁剪至上限
- `_summarize_version(version)` — 版本详情 → 摘要
- `_normalize_settings(raw)` — 空 periods 填默认、按节次排序
- `_unique_schedule_items(courses)` — 真实课表按课程去重后转 PlanItem
- `_write_atomic(path, payload)` / `_read_text(path)` / `_quarantine(path)` — 线程池 IO 原语

## 审查修复（s5）

- `patch_item` 增加 `forced` 参数，可更新/清除课程项的强制标记。

## 任务 007 s1（基本要求与预制课程）

- `default_settings` 填充全部基本要求新增字段（校区、预期学分/课程量、必选课程、希望/规避词条、兴趣方向、额外注意事项、换校区用时）。
- `_normalize_settings` 兼容旧设置 JSON：先把默认设置与原始字典合并再校验，缺失的新字段取默认值，用户显式填写（含空值）保持原值。
- `patch_item` 支持可选 `prefab`，用于切换预制标记。
- `ensure_default_plan` 生成的「当前课表」保留全部真实课表课程；由 `schedule_course_to_item` 把含「必修」的课程标记为 `prefab=true`，不在此处过滤。

## 任务 006 s2（计划版本历史）

- 状态结构新增 `history`；`_parse_state` 对历史做宽松校验，`_serialize_state` 输出历史。
- 所有计划变更（手动与 AI）在同一 client 锁内记录变更后快照，`source` 为 `manual`/`ai`，`label` 说明操作；每计划最多 50 版。
- 批量加/删与替换由 store 完成单次原子写，避免多次 CRUD 产生半写与版本碎片。
- `restore_version` 复制快照的 name/items，更新 `updated_at` 后记为一条新版本，避免历史断裂。
- 计划详情（`Plan`）不包含 history，版本列表只返回 `PlanVersionSummary`。

## 被依赖

<!-- 无已知消费者 -->

