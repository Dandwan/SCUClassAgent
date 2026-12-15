# plans/course_resolver.py

## 功能

把课程目录 / 真实课表的课程转换为 `PlanItem`，并为加课请求定位课程。复用既有 scraper 与教务会话客户端，不新增网络请求方式。

`resolve_plan_item` 先查询 `fetch_available_courses(mode="free")`，再查询 `fetch_user_schedule()`，按 `(course_code, seq_code)` 精确匹配；目录来源记 `source="catalog"`，课表来源记 `source="schedule"` 且容量字段置 0；均未命中返回 `None`。两种来源都用 `parse_weeks` 填充 `weeks` 并记录 `snapshot_at`。

## 关系

### 调用 / 引用

- `models/schemas.py` — 使用 `CourseInfo`、`ScheduleCourse`、`PlanItem`
- `plans/weeks.py` — 调用 `parse_weeks`
- `scraper/courses.py` — 调用 `fetch_available_courses`
- `scraper/schedule.py` — 调用 `fetch_user_schedule`

### 被导入

- `plans/store.py` — 使用 `schedule_course_to_item` 预置「当前课表」
- `plans/tools.py` — 使用 `resolve_plan_item`、`course_to_item`
- `routers/plans.py` — 使用 `resolve_plan_item`、`schedule_items`

## 关键词

### 函数

- `course_to_item(course)` — CourseInfo → PlanItem（source=catalog）
- `schedule_course_to_item(course)` — ScheduleCourse → PlanItem（source=schedule，容量置 0）
- `schedule_items(client)` — 获取真实课表并转为 PlanItem 列表
- `resolve_plan_item(client, course_code, seq_code)` — 先目录后课表匹配，未命中返回 None
- `_weeks_of(week_desc)` — parse_weeks 的轻量包装
- `_now_iso()` — 生成 UTC ISO 快照时间

## 任务 005 追加（资格/强选）

- `course_to_item` 额外填充 `department`、`restriction`、`selection_mode`；schedule 来源对应字段留空。

## 任务 006 追加（通用工具层，s1）

- `course_to_item` 额外填充 `course_category`、`course_category2`，供优化器类别偏好与查询摘要使用；schedule 来源对应字段留空。

## 任务 007 s1（预制课程）

- `schedule_course_to_item` 复制 `course_property`，并按属性是否含「必修」设置 `prefab`（必修为 true，其余 false）。
- `course_to_item`（目录来源）显式设置 `prefab=False`。

## 被依赖

<!-- 无已知消费者 -->

