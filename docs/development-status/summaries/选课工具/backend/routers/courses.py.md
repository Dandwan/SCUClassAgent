# routers/courses.py

## 功能

课程 API 路由。提供四个端点：
- `GET /api/courses` — 返回可选课程列表（分页），支持 mode/keyword/campus/teacher/department/course_category/hide_conflict/page/page_size 参数，返回 PaginatedData 格式 `{items, total, page, page_size}`
- `GET /api/courses/filters` — 返回筛选选项，代理到 `/api/proxy/filter-options`
- `POST /api/courses/select` — 真实选课操作：先调用 checkInputCodeAndSubmit 验证，验证通过后调用 waitingfor 提交
- `GET /api/courses/{course_code}` — 返回单门课程详情

## 关系

### 调用 / 引用

- `proxy/session.py` — 检查登录状态、获取客户端
- `scraper/courses.py` — 调用 `fetch_available_courses()`
- `scraper/schedule.py` — hide_conflict 时调用 `fetch_user_schedule()`
- `routers/proxy.py` — 调用 `_get_filter_options()` 获取筛选选项

## 关键词

### 函数

- `get_courses(request, mode, keyword, campus, teacher, department, course_category, hide_conflict, page, page_size)` — GET /api/courses（含分页、冲突筛选兜底）
- `get_course_filters(request)` — GET /api/courses/filters（代理到 proxy 的筛选选项）
- `select_course(request, body)` — POST /api/courses/select（两步提交：验证→提交）
- `get_course_detail(course_code, request)` — GET /api/courses/{course_code}

## 被依赖

<!-- 无已知消费者 -->

