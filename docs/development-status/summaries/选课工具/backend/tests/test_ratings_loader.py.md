# tests/test_ratings_loader.py

## 功能

标准库 `unittest` 覆盖评价数据加载与校验（任务 010 s7）。在临时目录构造小型
teachers/courses/evaluations 数据集与 manifest，不读取真实用户数据。

- 正常加载：版本/生成时间/来源/计数、全部索引（教师按 key/name、课程按 key、
  评价按 id/teacher_key/course_key）。
- `read_manifest` 返回合法 manifest。
- 失败路径：缺文件、sha256 不一致、行数与 manifest 或 counts 不一致、
  `schema_version` 不受支持、jsonl 行非法 JSON、缺 manifest。

## 关系

### 调用 / 引用

- `ratings.loader` — `load_from_dir`、`read_manifest`、`RatingsLoadError`
- 标准库 `hashlib`、`json`、`tempfile`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestLoadValid` — 正常加载与索引
- `TestLoadFailures` — 全部校验失败分支

### 辅助

- `_jsonl(rows)` / `_dataset()` / `_manifest(files, ...)`

## 被依赖

<!-- 无已知消费者 -->
