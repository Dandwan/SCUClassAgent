# 选课工具/server/src/ratings/matcher.ts

## 功能

选课课程到评价库教师/课程档案的匹配（任务 012 s3），对齐原 Python `ratings/matcher.py`：

- `isPlaceholder` / `parseTeacherNames`：过滤外聘/兼职/待定等占位名并去重。
- `matchTeacher`：`姓名|学院` 精确 → 同名档案唯一 → 同名多档优先同学院 → 否则评价数最多；返回方法与档案。
- `matchCourse`：归一化课名精确 → 去 `体育-\d+` 前缀 → 教师课程列表归一化相等 → 互相包含（长度差 ≤4）→ 教师匹配后模糊相似度 ≥0.9；方法常量 `exact/strip/teacher-exact/teacher-contain/fuzzy`。
- `sequenceRatio`：移植 Python `difflib.SequenceMatcher.ratio()` 的最长匹配块递归算法。
- `MatchResult`：`matched` 为教师或课程任一命中；`resolve(data|null, ...)` 无数据时返回空结果。
- 不读磁盘、不访问网络。

## 关系

### 调用 / 引用

- `选课工具/server/src/ratings/loader.ts` — `RatingsData`、类型守卫与取值辅助。
- `选课工具/server/src/ratings/normalize.ts` — 学院映射、课名/教师名归一化。

### 被依赖

- `选课工具/server/src/routers/ratings.ts` — `resolve` 与批量解析。
- `选课工具/server/tests/ratings.matcher.test.ts` — 教师/课程匹配与相似度用例。

## 关键词

### 导出

- `matchTeacher` / `matchCourse` / `resolve`
- `parseTeacherNames` / `isPlaceholder`
- `sequenceRatio`
- `MatchResult`
- `TEACHER_METHOD_*` / `COURSE_METHOD_*`

## 被依赖

<!-- 无已知消费者 -->

