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

