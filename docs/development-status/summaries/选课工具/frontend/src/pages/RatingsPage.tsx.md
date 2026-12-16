# frontend/src/pages/RatingsPage.tsx

## 功能

评价库页面（任务 010 s9 由占位替换为真实页面）。

- 页头「教师评分与评价库」与「管理数据」入口（`/settings`）。
- 搜索框 + 教师/课程 Tab；输入 300ms 防抖后请求服务端搜索，Tab/关键词变化时重置分页。
- 数据状态条：显示已启用与教师/课程/评价统计、生成日期；未导入或已停用时显示黄色状态与引导卡（按「前往设置导入 / 前往设置启用」区分）。
- 教师卡：姓名、学院、课程数、均分、星星、评价数、点名摘要与给分摘要、点名频率堆叠条；点击打开教师评价抽屉。
- 课程卡：课名、班级数、教师数、均分、星星、评价数；**不展示考勤频率**；点击打开课程评价抽屉。
- 搜索服务端分页（每页 20），上一页/下一页；无匹配或空数据给出空状态，状态读取失败可重试。
- 评价数据未启用时不请求搜索/详情，输入与 Tab 禁用；抽屉通过 `key` 在目标变化时重挂载以重置分页。

## 关系

### 调用 / 引用

- `react-router-dom` — `Link` 跳转 `/settings`
- `hooks/useRatings.ts` — `useRatingsStatus`、`useRatingSearch`
- `components/RatingDrawer.tsx` — `RatingDrawer`、`RatingTarget`
- `components/ratingDisplay.tsx` — 星星、堆叠条、枚举文本、均分格式化

### 被导入

- `App.tsx` — `/ratings` 受保护路由

## 关键词

### 组件

- `RatingsPage` — 无 props
- 内部 `TeacherCard` / `CourseCard` — 结果卡

### 状态与分页

- `tab`（teacher/course）、`input`/`query`（防抖）、`offset`（每页 20）、`target`（抽屉目标）

## 被依赖

<!-- 无已知消费者 -->

