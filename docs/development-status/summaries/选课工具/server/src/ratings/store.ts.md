# 选课工具/server/src/ratings/store.ts

## 功能

教师评价数据单例状态与 zip 导入（任务 012 s3），对齐原 Python `ratings/store.py`：

- 路径：`RATINGS_DIR/data/` 存 manifest 与三个 jsonl；`RATINGS_DIR` 同级 `ratings.json` 存启用状态、版本与导入时间。
- `RatingsStore`：串行化状态操作；惰性加载 `RatingsData`；`status` 返回 enabled/data_present/schema_version/generated_at/imported_at/source/counts/error；`getData` 未启用或校验失败返回 null。
- `importZip`：限制 zip 大小（`RATINGS_MAX_ZIP_MB`）→ `fflate` 读取条目 → 仅允许四个根文件，拒绝重复名、路径穿越、绝对路径、反斜杠、目录、符号链接与超大解压体积 → 解压到 `RATINGS_DIR` 下临时目录 → `loader.loadFromDir` 校验 → 原子重命名替换 `data/` 并写状态；失败删除临时目录、保留/回滚旧数据。
- `setEnabled`：无数据或校验失败拒绝启用；成功后写状态。
- `delete`：删除本机 data 与状态文件，可重复调用。
- `ALLOWED_FILES` 白名单导出；`getStore()` 提供进程单例。
- 只使用纯 JS `fflate`，不引入原生模块；不写项目目录。

## 关系

### 调用 / 引用

- `node:crypto`、`node:fs/promises`、`node:path` — 随机名与文件操作。
- `fflate` — zip 元数据读取与解压。
- `选课工具/server/src/config.ts` — `ratingsDir`、`ratingsMaxZipMb`。
- `选课工具/server/src/lib/json.ts` — `ensureDir`、`writeFileAtomic`、`isNodeError`。
- `选课工具/server/src/lib/errors.ts` — 错误消息。
- `选课工具/server/src/models/schemas.ts` — `RatingsStatus` 返回类型。
- `选课工具/server/src/ratings/loader.ts` — manifest/数据校验与索引。

### 被依赖

- `选课工具/server/src/routers/ratings.ts` — 状态、导入、启停、删除与查询。
- `选课工具/server/tests/routers.ratings.test.ts` — zip 导入/回滚/拒绝用例。

## 关键词

### 导出

- `RatingsStore`、`getStore`
- `RatingsImportError`
- `ALLOWED_FILES`
- `RatingsStoreOptions`

### 安全

- 大小限制 / 四文件白名单 / 路径穿越 / 符号链接 / 原子替换 / 失败回滚

## 被依赖

<!-- 无已知消费者 -->

