# frontend/src/components/RatingDrawer.tsx

## 功能

教师 / 课程评价抽屉（任务 010 s9 新增）。接收目标 `{kind, key}`，通过 `useRatingDetail` 按需拉取详情与评价分页。

- 教师详情：均分、评价数、点名/给分摘要、点名频率堆叠条、给分柱状图、考核方式标签、评价正文分页。
- 课程详情：均分、评价数、班级/教师数、给分分布与考核方式；**不展示考勤频率**。
- 评价分页：默认每页 20 条，上一页/下一页切换 `offset`；评价条目按教师显示课程名，课程显示合上标记；课程评价不显示点名。
- 教师与课程互相跳转：课程详情的教师按钮直接 `onNavigate`；教师详情的「开设课程」通过 `resolveRatings` 解析课程 key 后跳转，失败给出可读提示。
- 数据未启用、404 或请求失败时显示可读空态，不崩溃；评价数据未启用时不请求详情（由 `enabled` 透传）。
- 复用 `.scrim`/`.sheet` 抽屉；打开时锁定页面滚动，支持 ESC 关闭。目标变化时由页面以 `key` 重挂载以重置分页。

## 关系

### 调用 / 引用

- `hooks/useRatings.ts` — `useRatingDetail`、`RatingKind`
- `api/client.ts` — `resolveRatings`、教师/课程详情与评价类型
- `components/ratingDisplay.tsx` — 枚举文本/颜色、星星、分布与日期格式化
- `styles/layout.css` — `.scrim`、`.sheet`、`.sheet-head/body`
- `styles/pages.css` — `.rating-summary`、`.rating-stats`、`.rating-section`、`.evaluation`、`.course-teacher-list`、`.rating-pagination`

### 被导入

- `pages/RatingsPage.tsx` — 渲染评价抽屉并维护当前目标

## 关键词

### 组件

- `RatingDrawer({target, enabled, onClose, onNavigate})`
- 内部 `EvaluationItem` — 单条脱敏评价

### 类型

- `RatingTarget` — `{kind: 'teacher' | 'course', key: string}`

## 被依赖

- `pages/RatingsPage.tsx`
