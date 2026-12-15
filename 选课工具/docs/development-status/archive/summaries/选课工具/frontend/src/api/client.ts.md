# frontend/src/api/client.ts

## 功能

API 客户端模块。封装所有后端 API 调用：`fetchLoginPage()`、`submitLogin()`、`checkLoginStatus()`、`fetchSchedule()`、`fetchCourses()`、`selectCourse()`、`fetchFilterOptions()`、`submitSelectCourse()`。每个函数返回 Promise，统一错误处理（401 → 跳转到登录页），请求超时 15s。

`submitLogin()` 支持两种签名：新签名接受 `Record<string, string>` 字段对象（透传教务原始表单的任意字段集合），旧签名 `(username, password)` 作为 convenience wrapper 保留。

`fetchCourses()` 返回分页数据 `ApiResponse<PaginatedData<CourseInfo>>`。

## 关系

### 被导入

- `hooks/useAuth.ts` — 调用 `checkLoginStatus()`、`submitLogin()`
- `hooks/useCourses.ts` — 调用 `fetchCourses()`、`fetchSchedule()`、`fetchFilterOptions()`、`submitSelectCourse()`
- `pages/LoginPage.tsx` — 调用 `checkLoginStatus()`、`submitLogin()`（任务 002 新增）

## 关键词

### 类型

- `LoginStatus` — `{logged_in: boolean}`
- `LoginSubmitResult` — `{success: boolean, error?: string}`
- `FilterOption` — `{code: string, name: string}` 筛选选项
- `FilterOptions` — `{departments: FilterOption[], categories: FilterOption[], categories2: FilterOption[], campuses: FilterOption[]}` 筛选选项集合
- `PaginatedData<T>` — `{items: T[], total: number, page: number, page_size: number}` 分页数据
- `CoursesQuery` — `{keyword?, campus?, teacher?, hide_conflict?, mode?, department?, course_category?, page?, page_size?}`
- `TimeSlot` — `{weekday, start_period, duration}`
- `CourseInfo` — 完整课程信息（含 `department_code`, `course_category`, `course_category_code`, `course_category2`, `course_category2_code`, `selection_mode`, `restriction`, `week_desc`）
- `ScheduleCourse` — 课表课程信息（含 `course_property`, `course_category`, `status`, `week_desc`）
- `SelectCourseRequest` — 选课请求体
- `SelectCourseResult` — 选课结果
- `ApiResponse[T]` — 通用响应

### 函数

- `request[T](url, options)` — 基础请求封装（超时、错误处理）
- `fetchLoginPage()` — GET /api/proxy/login
- `submitLogin(fields)` / `submitLogin(username, password)` — POST /api/proxy/submit（任务 002 新增重载签名）
- `checkLoginStatus()` — GET /api/proxy/status
- `fetchSchedule()` — GET /api/schedule
- `fetchCourses(filter?)` — GET /api/courses，返回 `ApiResponse<PaginatedData<CourseInfo>>`
- `selectCourse(courseCode)` — POST /api/courses/:code/select
- `fetchFilterOptions()` — GET /api/filter-options，获取部门/课程类别等筛选选项
- `submitSelectCourse(data)` — POST /api/courses/select，提交选课请求
