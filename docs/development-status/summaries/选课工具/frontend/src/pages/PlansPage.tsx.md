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

## 任务 011 s4（统计图自适应量程）

- 移除 `METRIC_META` 的固定 `max`（压力 100 / 课时 12 / 概率 100%）与 `TICK_PCTS` 固定百分比坐标。
- 新增纯函数 `computeAxisDomain`：对每条轴所属统计量的全部可见序列取值（概率先 ×100 转百分比）计算 `[min,max]`，约 10% 留白，按 `1/2/5×10^n` 选择“好看”步长并生成 4–5 个刻度（无法命中时取最接近 5 个且≥3 个）。
- 概率轴上限 100%、下限 0；压力/课时下限 0、无写死上限；空序列/单点/全等/全 0 用 `MIN_SPAN`（压力 10、课时 2、概率 10 个百分点）保证稳定可读量程；所有刻度与比例尺输出有限，避免 NaN/Infinity 与 step=0。
- 左右两轴独立计算量程；折线、柱状、网格线、左右轴标签、悬停提示（仍用 `formatMetricValue` 原始值）全部改用新比例尺；最多 4 条曲线/两类统计量、图例删除、折线柱状切换、空计划/401 降级提示保持不变。
- `CHART_PAD_LEFT` 52、双轴右侧留白 60，容纳不同位数的轴标签；不引入依赖。

## 任务 011 s6（恒定 / 临时课表 UI）

- 移除首次进入调用 `useEnsureDefaultPlan` 与「用当前真实课表预置」开关；`handleCreatePlan` 只提交 `{ name }`，成功后选中新方案并提示自动带入的恒定课程数量。
- 方案列表继续由 `usePlans()` 提供（后端已排除恒定），前端再按 `kind ?? 'candidate'` 过滤恒定。下拉仅含临时/候选，临时 option 加「临时 · 」前缀（后端保证置顶），当前类型在旁侧用 `.tag` 展示；选中恒定时用禁用 option「恒定课表（编辑中）」占位，避免原生 select 空白。
- 新增恒定置顶区 `.constant-panel`（位于方案工具栏上方）：存在时显示门数/学分与「当前编辑」，点击或回车选中恒定课表，随后侧栏重命名/删除/复制、添加课程、分析、版本历史等与普通方案一致；不存在或为空时提供「以教务已选课程建立」按钮。教务不可用时显示 `.constant-panel-hint` 可读提示，但仅在恒定摘要与状态两个 query 完成首次加载后才渲染（避免空安全状态导致登录误报闪烁）；手动建立失败在页面消息或弹窗内展示后端错误（401 提示先登录教务）。
- 课表网格 `courseMeta` 与课程项列表把旧「预制」逻辑替换为 `item.constant` 的「恒定」标签；移除课程项「预制」开关与 `handleToggleItem` 的 `prefab` 分支，保留锁定/必选/强制及移除操作。
- 新增 `.plans-toolbar`：方案下拉、当前类型标签、临时⇄候选 `.segmented`（仅普通方案显示，不出现恒定选项，调用 `useUpdatePlanKind`），以及仅当存在临时方案时显示的「清理临时课表（N）」按钮。
- 清理弹窗复用 `.modal`：列出全部临时方案名称与门数/学分，提示不可撤销且不影响候选/恒定；确认调用 `useCleanupTemporaryPlans`，成功关闭；若当前选中方案在 `plan_ids` 中则切到恒定（存在时）否则第一个候选，失败在弹窗内展示可读错误。
- 两种恒定询问弹窗（`.modal.compact`）：bootstrap 在 `needs_bootstrap && schedule_available && 恒定摘要为空` 且首次加载完成后自动打开，确认调用 `useBootstrapConstantPlan` 并选中新恒定，暂不建立调用 `useDismissConstantBootstrap`；update 在 `missing_from_schedule.length > 0 && !dismissed` 时打开，列出缺失课程并明确「只减不增、不改其它方案」，确认调用 `useSyncConstantPlan`，暂不更新调用 `useDismissConstantUpdate`。本地 ref 防止忽略后在 query 刷新前重复弹出；教务不可用或已 dismissed 时不自动弹。一键选课/验证码/清理弹窗打开时让位。
- 选中保持逻辑改为「普通方案优先、其次恒定」；查询 refetch 期间不覆盖刚创建/刚建立的选中 id，删除或清理后再回退。

## 边界与保留

- 不改服务端、启动弹窗、`PlanStatsChart` 自适应算法；保留计划 CRUD、复制/重命名/删除、添加课程强选、版本回滚、一键选课、AI 侧栏挤压布局与只读课程抽屉。
