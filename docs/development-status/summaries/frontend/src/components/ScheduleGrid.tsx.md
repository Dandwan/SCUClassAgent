# frontend/src/components/ScheduleGrid.tsx

## 功能

课表时间网格组件（任务 010 s3 用 CSS Grid 重做）。7 天 × 12 节网格，课程块显示课程名与教室，点击可打开共享课程详情。

- 容器使用 `styles/pages.css` 的 `.week-grid`；`compact=true` 时改用 `.mini-grid`，按 1-2、3-4… 合并为 6 行，供概览页预览。
- 每格显式定位 `.ghead`/`.gtime`/`.gcell`，课程块按 `grid-column` 与 `grid-row: start / span duration` 摆放，裁剪越界节次。
- 同一 (星期, 起始节) 的多门课程用 `.split-left`/`.split-right` 并排显示。
- `conflictKeys?: Set<string>` 命中的课程加 `.conflict`（红色描边）；`courseMeta` 返回 `tags`/`background`/`border`，标签渲染为 `.gblock-tags`。
- 新增可选 `onCourseClick?: (course) => void`：有回调用时课程块可作为按钮点击（Enter/Space 同样触发）；`compact` 与点击回调均不传时保持既有行为。

## 关系

### 被导入

- `pages/DashboardPage.tsx` — 概览页紧凑课表预览
- `pages/SchedulePage.tsx` — 我的课表周视图
- `pages/PlansPage.tsx` — 模拟课表、冲突高亮与来源/锁定标记

## 关键词

### 组件

- `ScheduleGrid({courses, conflictKeys?, courseMeta?, compact?, onCourseClick?})` — 课表网格

### 类型

- `GridCourse` — 网格渲染所需最小课程字段
- `CourseMeta` — `{tags?, background?, border?}` 额外标记与配色

## 被依赖

<!-- 无已知消费者 -->

