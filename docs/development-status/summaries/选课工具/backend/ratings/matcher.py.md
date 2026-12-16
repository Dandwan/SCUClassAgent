# backend/ratings/matcher.py

## 功能

教师评价与选课课程的确定性匹配层（任务 010 s8）。先把教务课名归一化、拆分并归一化教师名、映射标准学院，再按提案第 6 节匹配教师与课程：

- 教师：`姓名|学院` 精确命中 → 同名唯一 → 同学院优先 → 评价数最多；占位名（外聘/兼职/待定/教室申请/无教师）过滤。
- 课程：归一化课名精确 → 去 `体育-\d+` 前缀 → 教师课程表精确 → 互相包含（长度差受限）→ 教师匹配成功后的 `difflib` 高相似度兜底。
- 返回 `MatchResult`，包含教师/课程匹配结果与匹配方法；无数据返回未匹配。
- 复用 `ratings.normalize` 的 `norm_course_name`、`split_teachers`、`normalize_name`、`CACHE_DEPT_TO_STD`，不另造归一化规则。

## 关系

### 调用 / 引用

- `backend/ratings/normalize.py` — 课名/姓名/学院归一化
- `backend/ratings/store.py` / `loader.py` — 通过索引查询档案
- `difflib` — 教师匹配后的保守 fuzzy

### 被导入

- `backend/routers/ratings.py` — resolve / resolve-batch
- `backend/ratings/__init__.py` — 包导出
- `backend/tests/test_ratings_matcher.py`

## 关键词

### 类与函数

- `MatchResult` — 教师/课程匹配结果与 method
- `is_placeholder(name)` / `parse_teacher_names(raw)`
- `match_teacher(...)` / `match_course(...)` / `resolve(...)`
- `_standard_college(...)` / `_teacher_course_entries(...)` / `_contain_match(...)`

## 任务 010 s8

- 严格按提案第 6 节实现，不加入去掉所有括号等高风险规则。
- 数据未启用/无数据时返回未匹配，不抛异常。
