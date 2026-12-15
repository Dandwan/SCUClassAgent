# models/schemas.py

## 功能

Pydantic 数据模型定义。为所有 API 响应提供结构化数据模型。定义 `CourseInfo`、`ScheduleCourse`、`TimeSlot`、`CourseFilter`、`FilterOption`、`FilterOptions`、`SelectCourseRequest`、`PaginatedData[T]` 和 `ApiResponse[T]`。上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串。TimeSlot.duration 上限从 4 扩大到 12。

## 关系

### 被导入

- `scraper/courses.py` — 使用 `CourseInfo`、`TimeSlot`
- `scraper/schedule.py` — 使用 `ScheduleCourse`、`TimeSlot`
- `routers/courses.py` — 使用 `SelectCourseRequest`

## 关键词

### 类

- `TimeSlot` — 上课时间段（weekday 1-7, start_period 1-12, duration 1-12）
- `CourseInfo` — 课程信息。含 course_code, seq_code, name, teachers, credit, exam_type, department, department_code, course_category, course_category_code, course_category2, course_category2_code, selection_mode, restriction, time_slots, campus, classroom, capacity, enrolled, remaining, week_desc
- `ScheduleCourse` — 课表课程。含 course_code, seq_code, name, teachers, credit, course_property, course_category, status, time_slots, campus, classroom, week_desc
- `CourseFilter` — 筛选参数（mode, keyword, campus, teacher, department, course_category, hide_conflict, page, page_size）
- `FilterOption` — 筛选选项（code-name 对）
- `FilterOptions` — 筛选选项集合（departments, categories, categories2, campuses 列表）
- `SelectCourseRequest` — 选课提交请求（course_code, seq_code, fajhh, token_value, input_code, deal_type）
- `PaginatedData[T]` — 分页数据包装（items, total, page, page_size）
- `ApiResponse[T]` — 通用 API 响应包装（success, data, error）
