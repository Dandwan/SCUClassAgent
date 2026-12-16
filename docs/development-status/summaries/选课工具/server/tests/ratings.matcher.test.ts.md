# 选课工具/server/tests/ratings.matcher.test.ts

## 功能

`ratings/matcher.ts` 的 Vitest 用例（任务 012 s3），移植原 Python `test_ratings_matcher.py`：

- 教师匹配：精确 `姓名|学院`、同名唯一、同名同学院优先、无学院取评价数最多、院系映射、占位过滤、未知教师。
- 课程匹配：归一化精确、全角罗马数字、体育前缀剥离、教师课程互相包含、fuzzy 需教师匹配、未命中。
- `resolve`：精确解析、仅课程命中、体育前缀、同名跨学院、占位教师仍命中课程、无数据空结果。
- 相似度：相同字符串为 1、近似课名达到 0.9 阈值。

数据全部在内存构造，不读取真实用户评价。

## 关系

### 调用 / 引用

- `选课工具/server/src/ratings/matcher.ts` — 匹配 API 与方法常量。
- `选课工具/server/src/ratings/loader.ts` — `RatingsData` 类型。

## 关键词

### 用例分组

- 教师匹配 / 课程匹配 / resolve / difflib 相似度

## 被依赖

<!-- 无已知消费者 -->

