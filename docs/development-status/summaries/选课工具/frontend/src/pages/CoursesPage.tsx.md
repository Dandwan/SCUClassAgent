# frontend/src/pages/CoursesPage.tsx

## 功能

课程列表页，核心交互页面。集成 FilterBar 筛选栏和 CourseCard 课程卡片列表，支持分页浏览（上一页/下一页按钮 + 页码指示）。包含选课对话框（Modal，输入 tokenValue 和 inputCode），调用 `submitSelectCourse` 提交选课请求。

使用 `useFilterOptions` hook 获取筛选下拉数据（部门、课程类别），传递给 FilterBar。管理 `page`/`pageSize` 状态，`handleFilterChange` 时重置 page 为 1。

显示总数和筛选计数，加载时显示骨架屏。

任务 005 s3 构建修复：移除未使用的 `BatchSelectData` 类型导入、未调用的 `buildPageParams()` 与未使用的 `isLoading` 解构，不改变页面行为；「加入模拟课表」工具栏仍留待 s4。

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

## 任务 005 追加（资格/强选）

- 新增模拟课表目标计划下拉（`usePlans`）与课程卡「＋模拟课表」加入。
- 加入遇 422「不可选」时确认后以 `force=true` 重试；结果用内联提示展示。

## 被依赖

<!-- 无已知消费者 -->

