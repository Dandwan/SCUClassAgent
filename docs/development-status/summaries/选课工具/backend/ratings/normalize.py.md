# ratings/normalize.py

## 功能

课名 / 教师名归一化与学院映射（任务 010 s7）。规则从
`teacher-rating/scripts/build_profiles.py` 原样移植，供评价库匹配使用；不重新发明口径。

- `CACHE_DEPT_TO_STD`：教务官方院系简称 → 评价库标准学院名（如 `化工学院` → `化学工程学院`、
  `临床医学院` → `华西临床医学院`）。
- `norm_course_name(name)`：NFKC → 全角括号转半角 → 去空白 → 统一 `－—–` 为 `-` →
  括号内罗马数字 `I/II/…/X` 转 `1/2/…/10`；保留括号内容。
- `split_teachers(raw)`：NFKC → `*`/`＊` 转空格并记录是否有主讲标记 → 去末尾「等」 →
  按 `，,、;；/` 切分 → 连续拉丁词合并为一个英文名；返回 `(tokens, has_primary)`。
  占位名（`外聘N`）不在本函数过滤，由匹配层处理。
- `normalize_name(tok)`：NFKC → 去 `*`/`＊` → 去末尾「等」→ 含拉丁字母时按 Title Case
  并压缩空白；否则去「老师/教授」后缀并去空白。

## 关系

### 调用 / 引用

- 标准库 `re`、`unicodedata`。

### 被导入

- `ratings/matcher.py`（后续阶段）— 课程/教师匹配复用归一化规则
- `tests/test_ratings_normalize.py` — 归一化单测

## 关键词

### 常量

- `CACHE_DEPT_TO_STD` — 教务院系简称到标准学院名映射
- `ROMAN_IN_PAREN` — 括号内罗马数字到阿拉伯数字映射

### 函数

- `split_teachers(raw)` — 拆分教师串，返回 `(tokens, 是否有主讲标记)`
- `normalize_name(tok)` — 教师姓名归一化
- `norm_course_name(name)` — 课程名归一化

## 被依赖

<!-- 无已知消费者 -->
