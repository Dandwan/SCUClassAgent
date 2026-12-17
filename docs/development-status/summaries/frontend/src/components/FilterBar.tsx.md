# frontend/src/components/FilterBar.tsx

## 功能

筛选条件栏组件。包含选课模式标签切换（自由选课/计划选课/院系选课/全校选课），部门下拉选择器和课程类别下拉选择器，文本搜索框（关键词搜索课程名/课程号/教师），校区下拉选择（望江/江安/华西），仅显示不冲突课程开关。

接收 `departments`、`categories`、`categories2` 三个 `FilterOption[]` props 用于填充下拉选项。模式标签使用 button 元素实现（非 select）。

筛选变更时触发 `onFilterChange` 回调，模式或筛选条件变更时级联重置分页（page 归 1）。

## 关系

### 被导入

- `pages/CoursesPage.tsx` — 课程列表页集成筛选栏

## 关键词

### 组件

- `FilterBar({onFilterChange, departments, categories, categories2})` — 筛选栏
- `FilterValues` — `{mode?: string, department?: string, course_category?: string, keyword?: string, campus?: string, hideConflict?: boolean}`

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s2（重设计）

- 改用新 CSS 类的筛选条（模式、关键词、院系、类别、校区、仅有余量、隐藏冲突、重置），保留原有回调、级联重置与关键词联想行为。

## 任务 013 s4（位置筛选）

- `FilterValues` 新增 `slots: SlotSelection[]`（`{ weekday, period }`，默认 `[]`）；`SlotSelection` 由本文件导出，供 `SlotPicker`/`CoursesPage` 复用。
- 新增 props `slots`（页面持有的已选格子，用于徽标与变更时保留）与 `onOpenSlotPicker`；筛选行新增「按课程位置」胶囊按钮，已选时显示数量徽标。
- `emitChange` 带上当前 `slots`，任何其它筛选变更都不会丢失位置筛选；重置筛选通过 `DEFAULT_FILTER` 同时清空 slots。
- 位置筛选本身不在此组件执行，由 `CoursesPage.filterAllCourses` 按「全部节次落在所选格子内」过滤。
