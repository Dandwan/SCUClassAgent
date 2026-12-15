# frontend/src/components/ScheduleGrid.tsx

## 功能

课表时间网格组件。7 天 × 12 节 HTML 表格网格，已有课程用色块标记（多门课不同颜色），支持跨行显示长课程。与现有 Excel 黄色标记逻辑一致。处理课程冲突占用表。

## 关系

### 被导入

- `pages/DashboardPage.tsx` — 首页课表预览
- `pages/SchedulePage.tsx` — 完整课表展示

## 关键词

### 组件

- `ScheduleGrid({courses})` — 课表网格，接收 `ScheduleCourse[]`
