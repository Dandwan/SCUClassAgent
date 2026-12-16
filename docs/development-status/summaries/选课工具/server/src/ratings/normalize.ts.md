# 选课工具/server/src/ratings/normalize.ts

## 功能

教师评价库的课名 / 教师名归一化与学院映射（任务 012 s3），逐条移植原 Python `ratings/normalize.py`：

- `CACHE_DEPT_TO_STD`：教务官方院系简称 → 评价库标准学院名（含 57 条映射）。
- `splitTeachers(raw)`：NFKC、`*`/`＊` 转空格、去末尾「等」、按 `，,、;；/` 切分；连续拉丁词合并为英文名；返回 `{ tokens, hasPrimary }`。
- `normalizeName(token)`：NFKC、去 `*`、中文去空格并去「老师/教授」后缀、英文按 Python `str.title()` 语义转 Title Case。
- `normCourseName(name)`：NFKC、全角括号转半角、去空格、`－—–` 统一为 `-`、括号内罗马数字 I/II/… 转 1/2/…。

规则与 Python 版逐条一致，不新增去括号等高风险归一化。

## 关系

### 调用 / 引用

- 无外部依赖；使用 JS 内建 `String.normalize("NFKC")` 与正则。

### 被依赖

- `选课工具/server/src/ratings/matcher.ts` — 教师拆分与课程名归一化。
- `选课工具/server/src/routers/ratings.ts` — 课程搜索归一化。
- `选课工具/server/tests/ratings.normalize.test.ts` — 归一化用例。

## 关键词

### 导出

- `CACHE_DEPT_TO_STD`
- `splitTeachers`
- `normalizeName`
- `normCourseName`

## 被依赖

<!-- 无已知消费者 -->

