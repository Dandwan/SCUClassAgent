# scraper/schedule.py

## 功能

已有课表爬取器。获取当前用户的课程表（已选课程的上课时间）。调用教务 API `GET /student/courseSelect/thisSemesterCurriculum/callback`，从 `dateList[].selectCourseList[]` 中提取详细课程数据。优先从 timeAndPlaceList 解析 TimeSlot（含 campus/classroom/week_desc），当该字段为空时兜底使用 `_parse_teaching_time` 文本解析。None 值统一使用 `or ""` 模式处理。结果按 client_id 缓存 5 分钟。

## 关系

### 调用 / 引用

- `config.py` — 读取缓存 TTL、JW_BASE_URL
- `models/schemas.py` — 使用 `ScheduleCourse`、`TimeSlot`

### 被导入

- `routers/schedule.py` — 课表端点调用 `fetch_user_schedule()`
- `routers/courses.py` — hide_conflict 时调用 `fetch_user_schedule()` 获取已有课表

## 关键词

### 函数

- `fetch_user_schedule(client, force_refresh)` — 主入口，调用 callback API 获取课表课程列表
- `_parse_schedule_item_from_api(item)` — 解析 dateList[].selectCourseList[] 单条 JSON → ScheduleCourse。关键映射：id.coureNumber→course_code, courseName→name, attendClassTeacher→teachers, unit→credit, timeAndPlaceList[]→TimeSlot, coursePropertiesName→course_property, courseCategoryName→course_category, selectCourseStatusName→status
- `_parse_teaching_time(raw)` — 兜底：解析教学时间文本（"星期一[1-2节]"格式）为 TimeSlot 列表
- `_parse_teacher(text)` — 解析教师字符串，去除末尾 * 并按分隔符拆分

## 被依赖

<!-- 无已知消费者 -->

