# frontend/src/pages/DashboardPage.tsx

## 功能

首页仪表盘。展示四个概览统计卡片（已选课程数、总学分、可选课程数、有余量课程数）、操作入口链接（浏览可选课程/查看完整课表）、课表预览（使用 ScheduleGrid 组件展示 7×12 网格）。

## 关系

### 调用 / 引用

- `hooks/useCourses.ts` — 使用 `useSchedule()`、`useCourses()`
- `components/ScheduleGrid.tsx` — 渲染课表网格

## 关键词

### 组件

- `DashboardPage` — 首页仪表盘
- `Card({title, value, unit, color})` — 统计卡片子组件

## 被依赖

<!-- 无已知消费者 -->

