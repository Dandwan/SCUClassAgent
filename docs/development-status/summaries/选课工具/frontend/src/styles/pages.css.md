# frontend/src/styles/pages.css

## 功能

页面级样式（任务 010 s1 新增），从 Demo 的 `styles.css` 拆分移植，供后续阶段页面重写直接复用：

- 概览：hero、统计卡、dash grid、时间线、快捷操作、数据状态。
- 课表网格：`.mini-grid`/`.week-grid`、`.gblock` 与冲突/锁定/并排状态、按天列表。
- 可选课程：筛选卡、搜索条、模式 Tab、课程卡（瘦高流媒体式、周内小课表、余量/概率）、分页。
- 模拟课表：汇总条、布局、添加课程结果、一键选课统计、双轴图表与图例、折叠详情、版本历史。
- 评价库：工具栏、状态、评分卡、分布条、评价明细、未导入引导、评分抽屉与设置页评价数据。
- 设置与登录：页签、作息网格、上游卡、品牌登录卡。
- AI 侧栏内部：头部、基本要求折叠区、当前计划、消息气泡、工具卡、askUser 卡、composer、错误/流式状态。
- 课表页 / 概览补充（任务 010 s3）：`.grid-scroll` 横向滚动容器、`.gblock-tags` 来源/锁定标签、`.schedule-list-item` 可点击行、`.timeline-empty` 空安排提示。
- 模拟课表补充（任务 010 s5）：`.plan-message`、`.cd-tags`/`.cd-actions` 折叠详情操作、`.chart-inner`/`.chart-empty`/`.chart-note` 图表容器与空态、`.callout` 提示块、`.oneclick-*` 清单/进度/结果、`.readonly-row`/`.period-readonly` 只读作息、`.modal.compact` 与验证码预览。
- 评价库补充（任务 010 s9）：`.rating-pagination` 搜索/评价分页条、`.rating-card:focus-visible` 键盘焦点、搜索/分段与教师课程跳转按钮的禁用态样式。
- 响应式断点：1120/960/760px 的页面布局调整；760px 下统计图容器保持 640px 宽以支持横向滑动。

## 被依赖

- `frontend/src/main.tsx` — 入口统一引入
- `frontend/src/components/AiSidebar.tsx`、`BasicRequirementsForm.tsx`、`ChipEditor.tsx`、`GrabTaskBar.tsx`、`RatingDrawer.tsx`、`RatingBadge.tsx`、`ratingDisplay.tsx`、`pages/RatingsPage.tsx` — 使用对应类名

## 任务 010 s12（收尾修复）

- 登录壳右列改为 900px、登录页增加 32px 内边距（移动端 16px），容纳校方 Shadow DOM 登录页宽度，避免表单挤到卡片外。
