# 选课工具/server/tests/fixtures/scraper/courses-free.json

## 功能

自由选课 `courseList` 脱敏夹具（任务 012 s5）：

- 两条 `rwRxkZlList` 记录，覆盖课程号/课序号/课程名/教师、学分、考试类型、院系与代码、课程类别（含二级）、选课方式、限制文本、校区、教学楼/教室、容量/余量、周次描述。
- 第一条使用 `skxq/skjc/cxjc` 时间段并携带 `zxjxjhh`；第二条无结构化时间，验证 `sjdd` 文本兜底（两个时间段）。
- 限制文本含「限制专业：计算机科学与技术,软件工程」，第二条为「面向全校」，用于专业资格与专业提取断言。

## 关系

### 调用 / 引用

- `选课工具/server/tests/scraper.courses.test.ts` — 字段映射、缓存、过滤与专业断言。
- `选课工具/server/tests/routers.courses.test.ts` — 课程列表/详情/专业路由 mock 响应。

## 关键词

### 内容

- 脱敏课程数据 / free 模式 / 多时间段兜底 / 专业限制

## 被依赖

<!-- 无已知消费者 -->

