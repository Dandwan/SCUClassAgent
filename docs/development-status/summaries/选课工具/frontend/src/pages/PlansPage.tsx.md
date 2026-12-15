# frontend/src/pages/PlansPage.tsx

## 功能

模拟课表与分析页（任务 005 新增）。首次进入调用一次 `ensure-default`（幂等）；顶部提供计划下拉与新建、重命名、删除、复制，支持「用当前真实课表预置」。

页面主区复用 `ScheduleGrid` 渲染当前计划的 7×12 模拟课表，按来源着色并显示锁定/必选标签，冲突课程红色描边（冲突键来自分析结果）。课程项列表展示课程名/教师/时间/学分/余量，提供锁定、必选开关与移除；页面内搜索（复用 `useCourses`，至少 2 字、350ms 防抖）可把课程加入当前计划，重复/失败给出内联提示。

设置面板可编辑 12 节起止钟点、睡眠+洗漱分钟数、午觉阈值与 5 项压力权重并保存；学期周数以分析结果只读展示（由课程周次推导）。数据区展示每天期望课时/P80、期望压力/P80、满课概率、午休/晚餐/过夜自由时间、午觉充足概率，并用内联 SVG 绘制周次压力折线（每日平均压力、整周总压力各自归一化），不引入图表库。文案明确标注「余量估算」与「自定义模型」。

任务 006 s5 新增「版本历史」面板：按时间倒序列出最近 50 个版本（来源「手动/AI」、时间、说明、门数与学分），每项提供「回滚」按钮；确认后调用回滚接口，成功后由 hooks 统一刷新计划、分析与版本列表。

## 关系

### 调用 / 引用

- `hooks/usePlans.ts` — 计划查询与全部 mutation
- `hooks/useCourses.ts` — `useCourses()` 做页面内课程搜索
- `components/ScheduleGrid.tsx` — 模拟课表网格、冲突高亮、来源/锁定标记
- `api/client.ts` — `CourseInfo`、`DayAnalysis`、`PlanItem`、`PlanSettings`、`PlanVersionSummary`、`StressWeights`、`WeekPoint` 类型
- `react-router-dom` — 由 `App.tsx` 挂载在受保护路由 `/plans`

## 关键词

### 组件

- `PlansPage` — 页面主体
- `DayCard` — 单日分析卡片
- `WeekStressChart` — 内联 SVG 周次压力折线图
- `Metric` — 指标行

### 状态与操作

- `selectedPlanId` / `plans` / `plan` / `analysis` / `settingsDraft` / `versions`
- `handleCreatePlan` / `handleRename` / `handleDelete` / `handleDuplicate`
- `handleAddCourse` / `handleRemoveItem` / `handleToggleItem`
- `handleSaveSettings` / `handleRestoreVersion`

## 任务 005 追加（资格/强选）

- 设置面板增加「我的专业」「我的年级」输入。
- 课程项与分析明细展示「不可选」「强制」标签与原因。
- `handleAddCourse` 支持 `force`：422 且含「不可选」时确认后强制重试。

## 审查修复（s5）

- `handleToggleItem` 支持 `forced`；强制项显示「取消强制」按钮。

## 被依赖

<!-- 无已知消费者 -->

