# 选课工具/server/src/ratings/loader.ts

## 功能

教师评价数据的读取、校验与内存索引（任务 012 s3），对齐原 Python `ratings/loader.py`：

- 常量 `MANIFEST_FILE`、`SCHEMA_VERSION=1`、`SUPPORTED_SCHEMA_VERSIONS`、`JSONL_FILES`。
- `RatingsLoadError`：数据缺失、损坏或与 manifest 不一致时抛出，调用方不得使用部分数据。
- `readManifest(dataDir)`：读取并校验 manifest 结构（schema_version、files.rows、files.sha256、counts）。
- `loadFromDir(dataDir)`：校验目录、三个 jsonl 的存在/行数/sha256 与 counts 一致性；逐行解析 JSON 对象；建立 `teachers_by_key`、`teachers_by_name`、`courses_by_key`、`evals_by_id`、`evals_by_teacher_key`、`evals_by_course_key` 索引。
- 类型守卫与取值辅助：`isPlainObject`、`asObject`、`asString`、`asInteger`、`asNumber`、`stringOrEmpty`、`listLength`、`intOrDefault`。
- 错误文案对齐 Python（含 `sha256 校验失败`、`行数不一致`、`counts`、`schema_version` 等关键词）。

只读本机文件，不访问网络、不写项目目录。

## 关系

### 调用 / 引用

- `node:crypto` — sha256。
- `node:fs/promises`、`node:path` — 文件读取与目录判断。
- `选课工具/server/src/lib/errors.ts` — 错误消息提取。

### 被依赖

- `选课工具/server/src/ratings/store.ts` — 导入校验与状态汇总。
- `选课工具/server/src/ratings/matcher.ts` — 索引类型与取值辅助。
- `选课工具/server/src/routers/ratings.ts` — 展示辅助函数。
- `选课工具/server/tests/ratings.loader.test.ts` — 加载与失败用例。

## 关键词

### 导出

- `RatingsLoadError`
- `readManifest` / `loadFromDir`
- `RatingsData` / `RatingsCounts`
- `JsonObject`、类型守卫与取值辅助

## 被依赖

<!-- 无已知消费者 -->

