# 选课工具/server/src/scraper/schedule.ts

## 功能

已选课表爬取与解析（任务 012 s5），对齐原 Python `scraper/schedule.py`：

- `fetchUserSchedule` 调用 `GET /student/courseSelect/thisSemesterCurriculum/callback`，从 `dateList[].selectCourseList[]` 提取课程。
- 单条映射：`id.coureNumber/coureSequenceNumber`、`courseName`、`attendClassTeacher`、`unit`、`coursePropertiesName`、`courseCategoryName`、`selectCourseStatusName`。
- 时间地点：`timeAndPlaceList[]` 的 `classDay/classSessions/continuingSession`，校区（文本包含判重）、教室（楼名+房号，多个以空格连接）、周次描述（首个非空）。
- 时间兜底：`timeAndPlaceList` 为空时解析 `teachingTime` 文本。
- 进程内按客户端缓存 `CACHE_TTL` 秒；`forceRefresh` 强制刷新；单条解析失败跳过；上游失败或非法 JSON 抛出 502 语义错误。
- `resetScheduleCache` 供测试清理。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 基地址与 `CACHE_TTL`。
- `选课工具/server/src/lib/text.ts` — 响应解码。
- `选课工具/server/src/lib/errors.ts` — 上游错误映射。
- `选课工具/server/src/models/schemas.ts` — `ScheduleCourse` / `scheduleCourseSchema`。
- `选课工具/server/src/scraper/courses.ts` — 复用 `ScraperClient`、教师与教学时间解析。

### 被导入

- `选课工具/server/src/routers/schedule.ts` — `/schedule`。
- `选课工具/server/src/routers/courses.ts` — `hide_conflict` 冲突过滤。
- `选课工具/server/tests/scraper.schedule.test.ts` — 解析与缓存用例。

## 关键词

### 导出

- `fetchUserSchedule` / `parseScheduleResponse` / `parseScheduleItemFromApi` / `resetScheduleCache`

## 被依赖

<!-- 无已知消费者 -->

