# plans/analysis.py

## 功能

模拟课表分析引擎。纯函数、只读、不发起网络请求，由路由层通过 `run_in_threadpool` 调用。

- `analyze_plan(plan, plan_settings, iterations) -> PlanAnalysis`：固定随机种子 42，同输入重复调用数值一致（`generated_at` 除外）；`iterations` 须为 1-5000，越界抛 `ValueError`。
- 单课概率：`source=="schedule"` 或 `locked`/`required` → 1.0；否则 `clamp(remaining/capacity, 0, 1)`；`capacity<=0` 时 `remaining>0 ? 1.0 : 0.0`。
- 蒙特卡洛：每轮按概率独立抽选课程，逐日统计期望课时/压力、P80（nearest-rank）、满课概率（1-8 节全占）。
- 压力公式：`per_period*课时数 + early_penalty*(1-2 节有课) + late_penalty*(9-12 节有课) + consecutive_penalty*Σ(L-1) + campus_transfer_penalty*相邻节次校区变化次数`。
- 分段：上午 1-4 节、下午 5-8 节、晚上 9-12 节。
- 时间窗口：午休（上午末节结束→下午首节开始）、晚餐（下午末节结束→晚上首节开始）、过夜（当天末节结束→次日首节开始，跨午夜计算并减 `sleep_wash_minutes`，不小于 0）；任一端无课为 `None`。午觉充足概率只统计午休窗口可得的迭代。
- 周次折线：`weeks=1..max_week(items)`，按课程 `weeks` 过滤；`weeks=[]`（解析失败）按全学期计入。
- 冲突：任意两门课在至少一周存在同天节次重叠时返回 `PlanConflict`；`weeks=[]` 视为与任何周次重叠。
- 跨校区用时（任务 007 s7）：按星期收集课程时间段并按开始节次排序；对相邻且周次重叠、校区不同且校区均非空的课程，用设置作息（缺失回退默认）计算前一段结束到后一段开始的分钟间隔；小于 `campus_transfer_minutes` 时在 `notes` 追加提示（星期、前后节次与课程、实际间隔、所需用时）。节次重叠的相邻课程由冲突检测负责，这里跳过；不改变压力公式与概率语义。
- `notes`：记录周次未解析、缺少上课时间、缺少课程名、空计划，以及换校区用时不足。
- 设置未带 `periods` 时回退 `config.settings.default_period_times`。

## 关系

### 调用 / 引用

- `config.py` — `default_period_times`（作息回退）
- `models/schemas.py` — `Plan`、`PlanItem`、`PlanSettings`、`PlanAnalysis`、`DayAnalysis`、`WeekPoint`、`PlanConflict`、`StressWeights`、`PeriodTime`
- `plans/weeks.py` — `max_week`

### 被导入

- `routers/plans.py` — `GET /plans/{plan_id}/analysis` 调用 `analyze_plan`
- `tests/test_analysis.py` — 单元测试直接调用

## 关键词

### 常量

- `RANDOM_SEED=42`、`MIN_ITERATIONS=1`、`MAX_ITERATIONS=5000`

### 函数

- `analyze_plan(plan, plan_settings, iterations)` — 分析入口
- `_selection_probability(item)` — 单课抽选概率（余量估算）
- `_simulate(...)` / `_Accumulator` — 蒙特卡洛逐日样本
- `_stress(occupied, weights)` — 压力公式
- `_windows(today, tomorrow, times, sleep_wash_minutes)` — 午休/晚餐/过夜窗口
- `_build_days(...)` / `_build_weeks(...)` — 每日与周次聚合
- `_detect_conflicts(items)` / `_weeks_overlap(...)` — 冲突检测
- `_campus_transfer_notes(items, plan_settings, times)` — 相邻跨校区课程用时不足提示
- `_period_label(start, end)` — 节次区间可读标签
- `_build_notes(items)` — 降级与缺失说明
- `_p80(values)` — nearest-rank 80 分位
- `_mean_int(values)` — 可选窗口均值

## 任务 005 追加（资格/强选）

- 分析前调用 `plans.eligibility.apply_eligibility`，逐门写入 `selectable` / `select_reasons`。
- `_selection_probability`：`forced` / `schedule` / `locked` / `required` → 1.0；不可选且未强制 → 0.0。
- `PlanAnalysis.items` 返回逐门资格与概率（`PlanItemEligibility`）。

## 被依赖

<!-- 无已知消费者 -->

