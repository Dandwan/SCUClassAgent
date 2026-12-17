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
- 响应式断点：1120/960/760px 的页面布局调整；760px 下统计图容器保持 660px 宽以支持横向滑动。

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s12（收尾修复）

- 登录壳右列改为 900px、登录页增加 32px 内边距（移动端 16px），容纳校方 Shadow DOM 登录页宽度，避免表单挤到卡片外。

## 任务 011 s4（统计图自适应量程）

- `.stats-chart .axis-text` 增加 `font-variant-numeric: tabular-nums`，自适应刻度标签（含小数）按位对齐、不抖动。
- `.stats-chart .grid-line` 增加 `shape-rendering: crispEdges`，网格线保持 1px 清晰。
- 760px 断点下统计图与 `.chart-inner` 最小宽度由 640px 调整为 660px，为更宽的左/右轴标签留出空间，仍由 `.chart-wrap` 横向滚动承载；视觉风格与既有页面一致。

## 任务 011 s6（恒定 / 临时课表 UI）

- 新增常量置顶区：`.constant-panel`（复用 `.card`，横向 flex、可换行、`[role="button"]` 悬停/焦点态）与 `.selected` 蓝色高亮，内部 `.constant-icon`、`.constant-title`、`.constant-panel-meta`、`.constant-count`、`.constant-panel-hint`；按钮仍用 `.btn.outline.sm`。
- 新增方案工具栏：`.plans-toolbar` / `.plans-toolbar-main` / `.plan-kind-switch` / `.plan-kind-label`，方案下拉最大宽 340px，类型切换复用 `.segmented.small` 与 `.tag`。
- 新增确认弹窗内容样式：`.cleanup-plan-list`、`.constant-missing-list`（分隔线、可滚动、右侧门数学分），弹窗骨架继续复用 `.modal` / `.modal-body` / `.modal-foot`。
- 新增 `.btn.danger:not(.ghost)` 实心红色危险按钮，用于清理临时课表二次确认（`btn ghost danger` 仍保持轻量文字危险操作）；`.plan-create-hint` 为新方案自动带入恒定课程的说明。
- 760px 断点：恒定置顶区纵向排列、元信息占满一行；方案工具栏纵向拉伸，下拉占满宽度，清理按钮左对齐。1440/1024 保持横向，AI 侧栏挤压由既有 flex 布局承载，无新增横向溢出。

## 任务 013 s2（设置页本地数据）

- 新增 `.data-dir-path`：数据目录路径等宽字体展示块，`word-break: break-all`，复用 `--surface-2`/`--line`/`--radius-xs` 与 `--mono`。
- 新增 `.data-actions`（操作按钮行）与 `.data-clear-list`（清空范围列表，分隔线样式，复用既有设置页间距）；确认弹窗继续使用 `.modal.compact`/`.callout danger`/`.note`。

## 任务 013 s4（位置筛选弹窗）

- 新增 `.slot-modal`（复用 `.modal` 骨架，宽 880px，移动端 92vw）、`.slot-hint`、`.slot-grid-scroll`。
- `.slot-grid` 为 8 列（节次列 + 7 天）× 13 行 CSS Grid，最小宽 620px，`touch-action: none` 支持拖动；`.slot-cell` 为可选中格子（蓝色实心 + ✓），`.slot-time` 显示节次与起始时间。
- `.slot-selected-block` 叠加真实已选课程：`--amber-tint` 底色、圆角、z-index 高于格子，含课程名与「已选」；`pointer-events: none` 只作标注，不拦截格子点击与拖动（s6 修正）。
- `.slot-filter-btn` / `.slot-badge` 为筛选栏入口与数量徽标；`.slot-foot` / `.slot-count` / `.slot-foot-actions` 为弹窗底栏。760px 断点下横向压缩网格并占满宽度。
