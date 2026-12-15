# frontend/src/hooks/useCourses.ts

## 功能

课程数据 Hook。封装 `@tanstack/react-query` 的课程、课表和筛选选项查询逻辑，提供 `useCourses(filter?)`、`useSchedule()` 和 `useFilterOptions()` 三个 hook。

`useCourses` 的 queryKey 包含完整的 filter 对象（含 mode、department、course_category、keyword、campus 等），filter 变化自动触发重新请求。缓存 5 分钟，重试 2 次。

`useFilterOptions` 缓存 30 分钟（staleTime: 30min），用于筛选下拉列表（部门、课程类别等）。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `fetchCourses()`、`fetchSchedule()`、`fetchFilterOptions()`

### 被导入

- `pages/DashboardPage.tsx` — 使用 `useSchedule()` 和 `useCourses()`
- `pages/CoursesPage.tsx` — 使用 `useCourses()`、`useSchedule()` 和 `useFilterOptions()`
- `pages/SchedulePage.tsx` — 使用 `useSchedule()`

## 关键词

### 函数

- `useCourses(filter?)` — React Query hook 获取课程列表，queryKey 包含完整 filter 对象
- `useSchedule()` — React Query hook 获取课表数据
- `useFilterOptions()` — React Query hook 获取筛选选项（部门、类别等），staleTime 30 分钟

## 被依赖

<!-- 无已知消费者 -->

