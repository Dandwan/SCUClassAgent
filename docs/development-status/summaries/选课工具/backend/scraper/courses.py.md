# scraper/courses.py

## 功能

可选课程爬取器。使用已登录的教务会话，按 mode 调用不同的教务 POST API 获取本学期可选课程列表。支持 4 种模式：free（自由选课，默认）、plan（方案选课）、depart（系任选课）、school（校任选课）。每种模式对应不同 API URL 和参数集（在 `_COURSE_API_CONFIG` 中定义）。API 响应为 JSON，分模式解析器提取课程数据。非教务原生的筛选参数（keyword/teacher/campus/department/course_category）在本地二次过滤。请求使用 form-encoded POST，单条解析无 sleep（性能优化），解析失败单门课程不中断整体流程，结果按 (client_id, mode) 缓存 5 分钟。

## 关系

### 调用 / 引用

- `config.py` — 读取抓取间隔、缓存 TTL、JW_BASE_URL
- `models/schemas.py` — 使用 `CourseInfo`、`TimeSlot`

### 被导入

- `routers/courses.py` — 课程列表端点调用 `fetch_available_courses()`

## 关键词

### 常量

- `_COURSE_API_CONFIG` — 各模式 API 配置字典（url + params）
- `_WEEKDAY_MAP` — 星期文本→数字映射
- `_POST_HEADERS` — POST 请求头（form-encoded + X-Requested-With）

### 函数

- `fetch_available_courses(client, mode, force_refresh, **filters)` — 主入口，按 mode 调用教务 API，解析 JSON 返回 CourseInfo 列表
- `_parse_free_course(item)` — 自由选课 JSON → CourseInfo。映射：kch→course_code, kxh→seq_code, kcm→name, skjs→teachers, xf→credit, kslxmc→exam_type, kkxsjc→department, kkxsh→department_code, kclbmc→course_category, kclbdm→course_category_code, kclbmc2→course_category2, kclbdm2→course_category2_code, kkxqm→campus, jxlm+jasm→classroom, bkskrl→capacity, bkskyl→remaining, skxq/skjc/cxjc→TimeSlot, xkmssm→selection_mode, xkxzsm→restriction, zcsm→week_desc
- `_parse_plan_course(item)` — 方案选课 JSON → CourseInfo。从 rwfalist[] 解析，用 courseNum/classNum/courseName 等字段名
- `_parse_depart_course(item)` — 系任选课 JSON → CourseInfo，当前委托给 _parse_free_course
- `_parse_teaching_time(raw)` — 兜底：解析教学时间字符串为 TimeSlot 列表（支持多种格式）
- `_parse_teacher(text)` — 解析教师字符串，去除末尾 * 并按分隔符拆分
- `_parse_int(value)` — 安全解析整数
- `_apply_local_filters(courses, filters)` — 本地二次过滤（keyword/teacher/campus/department/course_category）

## 被依赖

<!-- 无已知消费者 -->

