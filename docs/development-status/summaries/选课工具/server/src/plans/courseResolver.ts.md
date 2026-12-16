# 选课工具/server/src/plans/courseResolver.ts

## 功能

课程解析（任务 012 s6），移植原 Python `plans/course_resolver.py`：

- `courseToItem(course)`：可选课程目录 `CourseInfo` → `PlanItem`，来源 `catalog`，保留 `capacity/enrolled/remaining`，`prefab=false`，周次由 `parseWeeks(week_desc)` 解析。
- `scheduleCourseToItem(course)`：真实课表 `ScheduleCourse` → `PlanItem`，来源 `schedule`，容量/已选/余量一律置 0，复制 `course_property`，课程属性含「必修」时 `prefab=true`。
- `scheduleItems(client)`：拉取真实课表并逐门转换。
- `resolvePlanItem(client, courseCode, seqCode)`：先匹配自由选课目录（`fetchAvailableCourses` 的 free 模式），再匹配当前真实课表；命中返回 `PlanItem`，均未命中返回 `null`。
- `snapshot_at` 使用 UTC ISO（6 位微秒 + `+00:00`），与旧版 `_now_iso()` 一致。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `CourseInfo` / `ScheduleCourse` / `PlanItem` 与 `planItemSchema`。
- `选课工具/server/src/plans/weeks.ts` — `parseWeeks`。
- `选课工具/server/src/scraper/courses.ts` — `fetchAvailableCourses` 与 `ScraperClient`。
- `选课工具/server/src/scraper/schedule.ts` — `fetchUserSchedule`。

### 被导入

- `选课工具/server/src/plans/tools.ts` — 加课解析、候选构造与预检。
- `选课工具/server/src/routers/plans.ts` — 加课/预览解析、`from_schedule` 预置与 ensure-default 转换。
- `选课工具/server/tests/plans.courseResolver.test.ts` — 两种来源的容量/预制规则用例。

## 关键词

### 导出

- `courseToItem`、`scheduleCourseToItem`
- `scheduleItems`、`resolvePlanItem`

### 规则

- 目录来源保留容量字段 / 课表来源容量置 0 / 含「必修」即预制 / 周次显式解析 / 只读教务

## 被依赖

<!-- 无已知消费者 -->

