# ratings/loader.py

## 功能

评价数据加载、校验与内存索引（任务 010 s7）。只读本机目录，不访问网络；任一项
校验失败即抛 `RatingsLoadError`，调用方不得使用部分数据。

- `read_manifest(data_dir)`：读取并校验 manifest 结构（`schema_version` 受支持、
  三个 jsonl 的 rows/sha256 字段合法、`counts` 合法），不校验数据文件本身。
- `load_from_dir(data_dir)`：
  - 三个 jsonl 必须存在；逐文件流式计算 sha256 并与 manifest 比较；
  - 统计非空行数，必须同时等于 manifest 的 `rows` 与 `counts`；
  - 每行必须是 JSON 对象；解析失败报出文件名与行号；
  - 建立索引：`teachers_by_key`、`teachers_by_name`、`courses_by_key`、
    `evals_by_id`、`evals_by_teacher_key`、`evals_by_course_key`；
  - 返回不可变 `RatingsData`（含 manifest、版本、生成时间、来源、计数与索引）。
- 评价按 `course_name_norm` 归入课程索引；缺失时回退 `course_name`。
- `SUPPORTED_SCHEMA_VERSIONS = {1}`；`JSONL_FILES` 定义文件名到 counts 键的映射。

## 关系

### 调用 / 引用

- 标准库 `hashlib`、`json`、`re`、`dataclasses`、`pathlib`。
- `ratings/loader.py` 不依赖 `ratings/normalize.py`；归一化由匹配层负责。

### 被导入

- `ratings/store.py` — 导入校验与惰性加载调用 `read_manifest` / `load_from_dir`
- `tests/test_ratings_loader.py` — 加载与校验单测

## 关键词

### 常量

- `MANIFEST_FILE` / `SCHEMA_VERSION` / `SUPPORTED_SCHEMA_VERSIONS`
- `JSONL_FILES` — `teachers.jsonl` / `courses.jsonl` / `evaluations.jsonl` ↔ counts 键

### 类

- `RatingsLoadError` — 数据缺失、损坏或与 manifest 不一致
- `RatingsData` — 已校验数据与全部索引（frozen dataclass）

### 函数

- `read_manifest(data_dir)` — 读取并校验 manifest 结构
- `load_from_dir(data_dir)` — 全量校验、解析、建索引
- `_sha256_file(path)` / `_read_json_file(path, label)` / `_read_jsonl(path, label)`
- `_validate_manifest(manifest)` / `_build_index(teachers, courses, evals)`

## 被依赖

<!-- 无已知消费者 -->
