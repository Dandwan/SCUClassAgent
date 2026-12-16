# frontend/src/components/ratingDisplay.tsx

## 功能

评价展示共享常量与小组件（任务 010 s9 新增）。供评价库页面、评价抽屉与评分徽标复用，只做展示，不发起请求。

- 枚举文本与颜色：`CHECK_LABELS`/`CHECK_COLORS`（点名 10/20/80/90）、`SCORE_LABELS`/`SCORE_COLORS`（给分 10–50）、`EXAM_LABELS`（考核 10–40），与数据侧枚举一致。
- 格式化与统计：`formatScore`（均分，无数据显示「—」）、`dominantKey`（分布峰值）、`starPct`（1–5 分转星星百分比）、`formatRatingDate`（评价日期）。
- 组件：`RatingStars`（按 `--pct` 填充星星）、`RatingStack`（横向堆叠分布条 + 图例）、`RatingScoreBars`（给分柱状图）、`RatingExamChips`（考核方式百分比标签）。
- 空分布返回 `null`，避免渲染空条；颜色仅作视觉区分，不形成硬阈值。

## 关系

### 调用 / 引用

- `styles/pages.css` — `.stars`、`.stack`、`.stack-legend`、`.dist-bars`、`.bar-col`、`.exam-chips`
- `index.css` — `.stars` 基础样式

### 被导入

- `pages/RatingsPage.tsx` — 教师卡分布与星星
- `components/RatingDrawer.tsx` — 摘要、分布与评价条目
- `components/RatingBadge.tsx` — `formatScore`

## 关键词

### 常量

- `CHECK_LABELS` / `CHECK_COLORS` / `SCORE_LABELS` / `SCORE_COLORS` / `EXAM_LABELS`

### 函数

- `formatScore` / `dominantKey` / `starPct` / `formatRatingDate`

### 组件

- `RatingStars` / `RatingStack` / `RatingScoreBars` / `RatingExamChips`

## 被依赖

- `pages/RatingsPage.tsx`
- `components/RatingDrawer.tsx`
- `components/RatingBadge.tsx`
