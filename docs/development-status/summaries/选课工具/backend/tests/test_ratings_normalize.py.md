# tests/test_ratings_normalize.py

## 功能

标准库 `unittest` 覆盖从 `teacher-rating/scripts/build_profiles.py` 移植的归一化规则（任务 010 s7）：

- 课名：全半角括号/空格、括号内罗马数字、`－—–` 连字符统一、保留括号内容。
- 教师串：`*` 主讲标记、`，,、;；/` 分隔、连续拉丁词合并、末尾「等」、中英混排。
- 姓名：去 `*`、去「老师/教授」后缀、中文去空格、英文 Title Case。
- 学院映射：`CACHE_DEPT_TO_STD` 的教务简称到标准学院名。

## 关系

### 调用 / 引用

- `ratings.normalize` — `norm_course_name`、`split_teachers`、`normalize_name`、`CACHE_DEPT_TO_STD`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestNormCourseName` — 课名归一化
- `TestSplitTeachers` — 教师串拆分
- `TestNormalizeName` — 姓名归一化
- `TestCollegeMapping` — 学院映射

## 被依赖

<!-- 无已知消费者 -->
