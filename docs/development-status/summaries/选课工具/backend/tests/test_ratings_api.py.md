# tests/test_ratings_api.py

## 功能

标准库 `unittest` 覆盖评价数据管理端点（任务 010 s7）。所有 zip 与数据目录在
项目外临时目录，`settings.RATINGS_DIR` 指向临时路径，`get_store().reset()` 隔离状态；
不读取真实用户数据。

- status：初始未导入/未启用、无数据启用被拒。
- import：正常导入后启用、统计/版本/导入时间、数据目录与同级状态文件；
  重复导入替换旧数据且不残留 `.import-*`/`.backup-*`。
- 拒绝：超大（413）、损坏 zip、`../` 路径穿越、绝对路径、符号链接条目、缺文件、
  sha256 错误回滚、不支持的 schema_version。
- toggle：导入后停用/再启用；删除后数据目录与状态文件消失、可重复删除、可重新导入。
- 白名单常量与 `ALLOWED_FILES` 一致。

## 关系

### 调用 / 引用

- `routers.ratings` — 挂载端点
- `ratings.store` — `get_store`、`ALLOWED_FILES`
- `config.settings` — `RATINGS_DIR`、`RATINGS_MAX_ZIP_MB`
- 标准库 `zipfile`、`hashlib`、`json`、`tempfile`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestStatus` — 初始状态与无数据启用
- `TestImport` — 正常导入、重复导入
- `TestImportRejections` — 超大/损坏/穿越/绝对路径/符号链接/缺文件/sha256/schema
- `TestToggleAndDelete` — 启停与删除
- `TestAllowedFiles` — 白名单一致性

### 辅助

- `_parts` / `_zip` / `_valid_zip` / `RatingsApiTestBase.import_bytes`

## 被依赖

<!-- 无已知消费者 -->
