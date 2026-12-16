# frontend/src/components/RatingBadge.tsx

## 功能

课程评分徽标（任务 010 s9 新增）。用于课程卡标题旁显示均分与星星（如 `4.3 ★`）。

- `avg` 为 `null`/`undefined`，或明确传入 `count <= 0` 时不渲染（无数据不留占位）。
- 文本使用 `ratingDisplay.formatScore` 统一格式化；`title` 在传入评价数时显示条数。
- 数据由调用方通过 `useRatingsResolveBatch` 提供；本组件不发请求（任务 010 s10 接线）。

## 关系

### 调用 / 引用

- `components/ratingDisplay.tsx` — `formatScore`
- `index.css` — `.rating-badge` 共享样式

### 被导入

- 任务 010 s10 课程卡（`components/CourseCard.tsx`）

## 关键词

### 组件

- `RatingBadge({avg, count?, className?})`

## 被依赖

<!-- 无已知消费者（任务 010 s10 接入） -->
