# 选课工具/server/tests/fixtures/scraper/course-detail.json

## 功能

单门课程详情脱敏夹具（任务 012 s5）：

- 一条自由选课结构记录（`rwRxkZlList`），包含课程号 `304065012`、课序号、课程名、教师、学分、类别、限制、校区、教室、容量/余量与时间段。
- 供 `GET /courses/{course_code}` 命中与字段断言使用。

## 关系

### 调用 / 引用

- `选课工具/server/tests/routers.courses.test.ts` — 课程详情路由成功用例。

## 关键词

### 内容

- 脱敏课程详情 / free 结构

## 被依赖

<!-- 无已知消费者 -->

