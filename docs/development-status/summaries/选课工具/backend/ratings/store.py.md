# ratings/store.py

## 功能

评价数据单例状态与导入/删除（任务 010 s7）。所有公共方法用 `threading.RLock` 串行化；
数据目录与状态文件都在项目外。

数据布局：

- `RATINGS_DIR/data/`：校验通过的 `manifest.json` 与三个 jsonl。
- `RATINGS_DIR` 同级 `ratings.json`：`{"enabled", "schema_version", "generated_at",
  "imported_at", "source"}`，原子写入（临时文件 + `os.replace`，权限 0600）。

导入流程 `import_zip(content)`：

1. 拒绝超过 `RATINGS_MAX_ZIP_MB` 的内容；`BadZipFile` 转可读错误。
2. 校验 zip 条目：文件名必须是 `manifest.json`/`teachers.jsonl`/`courses.jsonl`/
   `evaluations.jsonl` 恰好四个；拒绝重复名、目录、绝对路径、`..`、反斜杠与符号链接
   （`create_system==3` 且 `external_attr` 为 symlink）；解压总量上限 512 MB。
3. 解压到 `RATINGS_DIR/.import-*` 临时目录，`loader.load_from_dir` 校验 schema/行数/sha256。
4. 旧 `data/` 先改名为 `.backup-*`，临时目录 `os.replace` 为 `data/`；写状态失败时
   删除新目录并恢复备份；成功后删除备份。失败均保留旧数据。

其它：

- `get_data()` 惰性加载，未启用或校验失败返回 `None`。
- `status()` 返回 enabled、data_present、schema_version、generated_at、imported_at、
  source、counts 与 error；`enabled` 仅在状态文件启用且数据可用时为真。
- `set_enabled(enabled)`：启用前会完整校验数据；无数据启用返回 `RatingsImportError`。
- `delete()` 只删除本机 `data/` 与状态文件，可重复调用。
- `reset()` 仅清内存缓存，供测试使用。

## 关系

### 调用 / 引用

- `config.py` — `RATINGS_DIR`、`RATINGS_MAX_ZIP_MB`
- `ratings/loader.py` — `read_manifest`、`load_from_dir`、`RatingsData`
- 标准库 `zipfile`、`tempfile`、`shutil`、`threading`、`pathlib`

### 被导入

- `routers/ratings.py` — 状态、导入、启停与删除端点
- `tests/test_ratings_api.py` — 通过 `get_store()` / `reset()` 测试导入与回滚

## 关键词

### 常量

- `ALLOWED_FILES` — 导入 zip 根目录的四个白名单文件
- `_MAX_UNCOMPRESSED_BYTES` — 解压总量安全上限（512 MB）
- `_STATE_FILENAME` — `ratings.json`

### 类

- `RatingsImportError` — 导入请求不合法、zip 损坏或校验失败
- `RatingsStore` — 评价数据单例状态

### 函数

- `get_store()` — 返回模块级单例
- `RatingsStore.import_zip(content)` / `set_enabled(enabled)` / `delete()` / `status()`
- `RatingsStore.get_data()` / `data_present()` / `is_enabled()` / `reset()`
- `RatingsStore.base_dir()` / `data_dir()` / `state_path()`
- `_validate_zip(content)` / `_extract(content)` / `_read_state()` / `_write_state(state)`

## 被依赖

<!-- 无已知消费者 -->
