# frontend/src/pages/PlansPage.tsx

## 功能

模拟课表与分析页（任务 005 新增）。首次进入调用一次 `ensure-default`（幂等）；顶部提供计划下拉与新建、重命名、删除、复制，支持「用当前真实课表预置」。

页面主区复用 `ScheduleGrid` 渲染当前计划的 7×12 模拟课表，按来源着色并显示锁定/必选标签，冲突课程红色描边（冲突键来自分析结果）。课程项列表展示课程名/教师/时间/学分/余量，提供锁定、必选开关与移除；页面内搜索（复用 `useCourses`，至少 2 字、350ms 防抖）可把课程加入当前计划，重复/失败给出内联提示。

分析设置面板（任务 007 s3 起精简）只可编辑 12 节起止钟点与换校区用时并保存；专业、年级与偏好在侧边栏「基本要求」中维护。学期周数以分析结果只读展示（由课程周次推导）。数据区展示每天期望课时/P80、期望压力/P80、满课概率、午休/晚餐/过夜自由时间、午觉充足概率，并用内联 SVG 绘制周次压力折线（每日平均压力、整周总压力各自归一化），不引入图表库。文案明确标注「余量估算」与「自定义模型」。

任务 006 s5 新增「版本历史」面板：按时间倒序列出最近 50 个版本（来源「手动/AI」、时间、说明、门数与学分），每项提供「回滚」按钮；确认后调用回滚接口，成功后由 hooks 统一刷新计划、分析与版本列表。

## 关系

### 调用 / 引用

- `hooks/usePlans.ts` — 计划查询与全部 mutation
- `hooks/useCourses.ts` — `useCourses()` 做页面内课程搜索
- `hooks/useOneClickSelect.ts` — 一键选课预检、逐门提交、验证码暂停、取消与结果清单
- `components/ScheduleGrid.tsx` — 模拟课表网格、冲突高亮、来源/锁定标记
- `api/client.ts` — `CourseInfo`、`DayAnalysis`、`PlanItem`、`PlanSettings`、`PlanVersionSummary`、`SelectPreflightItem`、`StressWeights`、`WeekPoint` 类型
- `react-router-dom` — 由 `App.tsx` 挂载在受保护路由 `/plans`

## 关键词

### 组件

- `PlansPage` — 页面主体
- `DayCard` — 单日分析卡片
- `WeekStressChart` — 内联 SVG 周次压力折线图
- `Metric` — 指标行
- `OneClickList` — 一键选课候选/跳过/失败/成功清单小卡

### 状态与操作

- `selectedPlanId` / `plans` / `plan` / `analysis` / `settingsDraft` / `versions`
- `oneClickConfirmOpen` / `captchaCode` / `oneClick`（一键选课 hook 状态）
- `handleCreatePlan` / `handleRename` / `handleDelete` / `handleDuplicate`
- `handleAddCourse` / `handleRemoveItem` / `handleToggleItem`
- `handleSaveSettings` / `handleRestoreVersion`
- `handleOpenOneClick` / `handleConfirmOneClick`

## 任务 005 追加（资格/强选）

- 设置面板增加「我的专业」「我的年级」输入。
- 课程项与分析明细展示「不可选」「强制」标签与原因。
- `handleAddCourse` 支持 `force`：422 且含「不可选」时确认后强制重试。

## 审查修复（s5）

- `handleToggleItem` 支持 `forced`；强制项显示「取消强制」按钮。

## 被依赖

<!-- 无已知消费者 -->


## 任务 007 s3（精简分析设置与预制开关）

- 分析设置面板只保留换校区用时（`campus_transfer_minutes`，默认 30）与 12 节作息；移除专业、年级、睡眠+洗漱、午觉阈值与压力权重的编辑控件（s8 起保存时不再回写这些非本面板字段）。
- 设置草稿在服务端值变化且用户未编辑时同步，避免侧边栏保存基本要求后被本页旧草稿覆盖。
- 课程项列表新增「预制」开关，调用 patch 切换 `prefab`；与锁定、必选、取消强制并列。

## 任务 007 s5（一键选课 UI）

- 新增「一键选课」卡片与按钮：点击先调用只读预检，再弹出二次确认框，展示候选（将提交）、跳过（已在课表）与失败（不提交，含原因）三组清单，并明确「真实提交、不可回滚」。
- 运行中禁用按钮与计划下拉，展示进度（已完成/候选数）、当前课程、逐门成功/失败结果；提供「取消后续提交」，已提交结果保留。
- 结束后展示成功、失败（含预检失败未提交与提交失败）与跳过清单，并提示失败项需前往课程列表页手动处理。
- 验证码弹窗沿用 CoursesPage 的交互样式但不重构它：暂停队列、展示图片与输入框，提交后只重试该门，可取消并停止后续提交；输入随验证码刷新自动清空。
- 文案固定说明「AI 助手不会执行真实选课，也没有任何选课工具」，按钮不可用时给出具体原因。

## 任务 007 s8（设置保存合并）

- `handleSaveSettings` 以最新 `usePlanSettings()` 服务端值为底，只覆盖本面板负责的 `periods` 与 `campus_transfer_minutes`，不把旧草稿中的基本要求字段写回，避免与侧边栏表单互相覆盖。
- 服务端设置尚未加载时（`settings` 为空）回退为保存当前草稿，保持现有行为。

## 任务 010 s5（按 Demo 重做）

- 结构改为 Demo 式：页头（方案下拉、复制、一键选课）、汇总条（课程/学分/冲突/自由日/压力指数）、`plan-layout` 主区（课表预览、双轴统计图、默认折叠的每节课详情）与侧栏（计划管理、添加课程、一键选课、只读作息、版本历史）。
- 计划 CRUD / 复制 / 重命名 / 删除、添加课程与 422 强选、锁定 / 必选 / 预制、版本回滚、一键选课确认 / 验证码 / 进度 / 取消全部保留；课表网格新增点击打开只读 `CourseDetailDrawer`。
- 移除分析设置表单，改为只读展示换校区用时与 12 节作息，并提供跳转 `/settings` 的入口；不再在本页保存设置。
- 新增 `PlanStatsChart`：日 × 时段 × 统计量（最多 4 条曲线、最多两类统计量），左右轴按压力 0–100 / 课时 0–12 / 满课概率 0–100% 显示真实量程，折线/柱状切换、图例删除、悬停每周原始值；数据来自 `usePlanSeries`（`/series`）。
- 统计图对空计划 / 无周次 / 分析序列 401 或加载失败给出可读提示，不影响计划页其他功能；不使用 Demo 假数据。
- 一次性弹窗改用 `layout.css` 的 `.modal` / `.modal-scrim` 类；样式补充在 `styles/pages.css`。
