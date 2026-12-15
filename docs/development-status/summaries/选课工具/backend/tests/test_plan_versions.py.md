# tests/test_plan_versions.py

## 功能

计划版本历史测试（任务 006 s2，对应提案 T3）。使用标准库 `unittest`，存储指向临时目录，隔离真实运行数据。

- `PlanVersionStoreBase`（`IsolatedAsyncioTestCase`）：临时 `plan_store_dir`，提供 `make_item` 与 `versions`。
- `TestVersionRecording`：创建/加课/更新/重命名/删除各生成版本且顺序、来源、快照正确；`source="ai"` 正确记录；批量加课/整体替换/批量删课各只生成一条版本；替换保持课程位置且单版本。
- `TestVersionCap`：连续 60 次重命名后版本数收敛到 `store.MAX_VERSIONS`（50），最旧被裁剪。
- `TestVersionRestore`：回滚恢复 name/items 且新增一条「回滚到版本」记录；支持 `source="ai"`；计划/版本缺失分别抛 `PlanNotFoundError` / `VersionNotFoundError`。
- `TestVersionResilience`：损坏的单条历史或整体历史不影响计划主体，新变更仍可继续记录；10 个并发加课全部串行化且版本不丢失。
- `TestVersionApi`（`TestClient`）：`GET /api/plans/{id}/versions` 返回摘要且无 `plan` 字段；`GET /api/plans/{id}` 不含 `history`；`POST .../versions/{vid}/restore` 返回回滚后的计划并新增版本；缺失计划/版本返回 404。

## 关系

### 调用 / 引用

- `plans/store.py` — 计划 CRUD、版本记录/列表/回滚、`MAX_VERSIONS`、异常与 `_state_path`
- `models/schemas.py` — `PlanItem`
- `routers/plans.py` — 挂载路由做端点测试
- `config.py` — 临时覆盖 `plan_store_dir`

### 被导入

- `unittest discover` 自动发现

## 被依赖

<!-- 无已知消费者 -->

