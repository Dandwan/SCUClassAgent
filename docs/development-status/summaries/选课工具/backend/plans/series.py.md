# plans/series.py

## 功能

模拟课表统计图的只读周序列（任务 010 s4）。纯函数、确定性、不访问教务、不使用随机数，相同计划与设置始终得到相同数值。

- `build_plan_series(plan, plan_settings, days=None, periods=None, metrics=None) -> PlanSeriesResponse`
  - 维度：`day`（`all`/`1`-`7`）× `period`（`all`/`morning`/`afternoon`/`evening`）× `metric`（`stress`/`periods`/`full_probability`）。
  - 周次：`weeks=1..max_week`，按课程 `weeks` 过滤；`weeks=[]`（解析失败）按全学期计入。
  - `all` 维为各星期（day）或各窗口平均值。
  - 维度参数可重复或逗号分隔，缺省返回全部 8×4×3 组合；非法取值抛 `ValueError`。
- 单课概率复用 `analysis._selection_probability`；计算前在副本上调用 `apply_eligibility`，使余量/冲突判定与分析一致，且不修改调用方计划。
- 期望节次：`q[p] = 1 - ∏(1 - p_i)`（节次 p 至少被一门选中课程覆盖），窗口内求和。
- 压力：复用 `stress_weights` 与连续节次/跨校区口径，按逐项独立期望计算：
  `per_period*Σq + early_penalty*P(1/2 节任一占用) + late_penalty*P(9-12 节任一占用) + consecutive_penalty*ΣP(p,p+1 同时占用) + campus_transfer_penalty*Σ[相邻代表校区不同]*P(p,p+1 同时占用)`。
  其中 `P(两节同时占用)=q_p+q_{p+1}-1+P(两节都空闲)`；代表校区取覆盖该节次概率最高的课程（同概率取原顺序更早者）。
- 满课概率：窗口内各节次覆盖概率的乘积近似。`all` 沿用 `analysis` 的 1-8 节「满课」定义；`morning` 1-4、`afternoon` 5-8、`evening` 9-12。
- 数值统一四舍五入 4 位，NaN/Inf 归一为 0，避免前端出现 NaN。
- 作息（`PlanSettings.periods`）不参与序列计算；空作息不影响结果。

## 关系

### 调用 / 引用

- `models/schemas.py` — `Plan`、`PlanItem`、`PlanSettings`、`StressWeights`、`PlanSeries`、`PlanSeriesResponse`
- `plans/analysis.py` — `_selection_probability`（单课概率口径）
- `plans/eligibility.py` — `apply_eligibility`（余量/冲突资格）
- `plans/weeks.py` — `max_week`

### 被导入

- `routers/plans.py` — `GET /plans/{plan_id}/series` 调用 `build_plan_series`
- `tests/test_plan_series.py` — 单元测试直接调用

## 关键词

### 常量

- `VALID_DAYS`/`VALID_PERIODS`/`VALID_METRICS` — 合法维度取值
- `_PERIOD_SETS` / `_FULL_SETS` — 压力/节次窗口与满课窗口

### 函数

- `build_plan_series(...)` — 序列入口
- `_resolve_tokens(...)` — 维度参数解析与校验
- `_active_in_week(item, week)` — 周次过滤
- `_day_entries(items, weekday)` — 某天课程覆盖项（概率/节次/校区/顺序）
- `_free_probability(...)` / `_period_probability(...)` — 空闲/覆盖概率
- `_expected_periods(...)` / `_expected_stress(...)` / `_full_probability(...)` — 三类统计量
- `_campus_by_period(...)` — 每个节次的代表校区
- `_round(value)` — 4 位取整并归一 NaN/Inf/-0.0

## 被依赖

<!-- 无已知消费者 -->
