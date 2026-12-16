# 选课工具/server/tests/ratings.normalize.test.ts

## 功能

`ratings/normalize.ts` 的 Vitest 用例（任务 012 s3），移植原 Python `test_ratings_normalize.py`：

- 课名：全角括号与空格、括号罗马数字转阿拉伯数字、连字符变体、括号内容保留、非罗马括号不变。
- 教师拆分：中文与主讲标记、多种分隔符、连续英文名合并、末尾「等」、中英混排、占位 token 保留。
- 姓名归一化：中文后缀/空格、星号、英文 Title Case。
- 学院映射：教务简称 → 标准名、标准名自映射。

## 关系

### 调用 / 引用

- `选课工具/server/src/ratings/normalize.ts` — 被测算子与映射。

## 关键词

### 用例分组

- 课名归一化 / 教师拆分 / 姓名归一化 / 学院映射

## 被依赖

<!-- 无已知消费者 -->

