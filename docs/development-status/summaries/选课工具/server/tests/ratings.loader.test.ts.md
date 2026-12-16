# 选课工具/server/tests/ratings.loader.test.ts

## 功能

`ratings/loader.ts` 的 Vitest 用例（任务 012 s3），移植原 Python `test_ratings_loader.py`：

- 使用 `fs.mkdtemp(os.tmpdir())` 临时目录构造小型 manifest 与三个 jsonl。
- 正常加载：schema/版本/来源/counts、教师/课程/评价索引与关联计数、`readManifest`。
- 失败：缺文件、sha256 不一致、manifest 行数不一致、counts 不一致、不支持的 schema_version、非法 JSON 行、缺少 manifest。
- 结束清理临时目录。

## 关系

### 调用 / 引用

- `node:crypto`、`node:fs/promises`、`node:os`、`node:path` — 临时数据与 sha256。
- `选课工具/server/src/ratings/loader.ts` — `loadFromDir` / `readManifest` / `RatingsLoadError`。

## 关键词

### 用例分组

- 正常加载 / 索引 / manifest 校验 / sha256 / 行数 / schema_version / 非法 JSON

## 被依赖

<!-- 无已知消费者 -->

