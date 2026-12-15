# frontend/src/pages/CoursesPage.tsx

## 功能

课程列表页，核心交互页面。集成 FilterBar 筛选栏和 CourseCard 课程卡片列表，支持分页浏览（上一页/下一页按钮 + 页码指示）。包含选课对话框（Modal，输入 tokenValue 和 inputCode），调用 `submitSelectCourse` 提交选课请求。

使用 `useFilterOptions` hook 获取筛选下拉数据（部门、课程类别），传递给 FilterBar。管理 `page`/`pageSize` 状态，`handleFilterChange` 时重置 page 为 1。

显示总数和筛选计数，加载时显示骨架屏。

## 关系

### 调用 / 引用

- `hooks/useCourses.ts` — 使用 `useCourses()`、`useSchedule()`、`useFilterOptions()`
- `components/CourseCard.tsx` — 循环渲染课程卡片
- `components/FilterBar.tsx` — 筛选栏
- `api/client.ts` — 调用 `submitSelectCourse()`

## 关键词

### 组件

- `CoursesPage` — 课程列表页（含分页、选课对话框）
- `SkeletonCard` — 加载状态骨架屏
