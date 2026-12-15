# frontend/src/components/ScheduleGrid.tsx

## 功能

课表时间网格组件。7 天 × 12 节 HTML 表格网格，已有课程用色块标记（多门课不同颜色），支持跨行显示长课程，处理课程冲突占用表。

任务 005 新增可选 props，同时保持既有调用完全兼容：

- `courses` 接受最小结构 `GridCourse`（`course_code`/`seq_code`/`name`/`teachers`/`classroom`/`time_slots`），`ScheduleCourse[]` 与 `PlanItem[]` 均可直接传入。
- `conflictKeys?: Set<string>` — 冲突课程键（`course_code/seq_code`）集合，命中时用 inset 红色描边，不改变布局。
- `courseMeta?: (course) => CourseMeta` — 按课程返回 `tags`（来源/锁定/必选）与 `background`/`border` 配色。

占用表在每次渲染时按星期预构建一次，避免重复计算。

## 关系

### 被导入

- `pages/DashboardPage.tsx` — 首页课表预览
- `pages/SchedulePage.tsx` — 完整课表展示
- `pages/PlansPage.tsx` — 模拟课表、冲突高亮与来源/锁定标记

## 关键词

### 组件

- `ScheduleGrid({courses, conflictKeys?, courseMeta?})` — 课表网格

### 类型

- `GridCourse` — 网格渲染所需最小课程字段
- `CourseMeta` — `{tags?, background?, border?}` 额外标记与配色

## 被依赖

<!-- 无已知消费者 -->

