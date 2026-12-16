# 选课工具/server/tests/scraper.schedule.test.ts

## 功能

`scraper/schedule.ts` 的 Vitest 用例（任务 012 s5），使用脱敏课表夹具与 mock 客户端：

- 逐字段断言课表课程：课程号/课序号/课程名/教师/学分/属性/类别/状态/时间段/校区/教室/周次。
- `timeAndPlaceList` 多段解析与 `teachingTime` 文本兜底。
- 无效条目跳过、越界节次导致单条失败。
- 进程内缓存命中与 `forceRefresh`；上游 5xx/非法 JSON 抛出 502 语义错误。

## 关系

### 调用 / 引用

- `选课工具/server/src/scraper/schedule.ts` — 被测算子。
- `选课工具/server/tests/fixtures/scraper/schedule.json` — 脱敏夹具。

## 关键词

### 用例分组

- 解析字段 / 兜底时间 / 缓存 / 错误

## 被依赖

<!-- 无已知消费者 -->

