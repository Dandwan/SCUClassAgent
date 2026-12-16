# 选课工具/server/tests/fixtures/scraper/courses-plan.json

## 功能

方案选课 `courseList` 脱敏夹具（任务 012 s5）：

- 单条 `rwfalist` 记录，覆盖 `courseNum/classNum/courseName/teacherName`、学分、考试类型、开课院系、课程类别、校区、教学楼/教室、容量、`planRemaining`、`weekNum/courseStartNum/continuingSession`、周次描述与 `zxjxjhh`。
- 用于断言方案选课字段映射与时间解析。

## 关系

### 调用 / 引用

- `选课工具/server/tests/scraper.courses.test.ts` — plan 模式解析断言。

## 关键词

### 内容

- 脱敏课程数据 / plan 模式

## 被依赖

<!-- 无已知消费者 -->

