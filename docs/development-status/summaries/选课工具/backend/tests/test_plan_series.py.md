# tests/test_plan_series.py

## 功能

标准库 `unittest` 覆盖计划周序列模块与端点（任务 010 s4）：

- 维度组合：`day`/`period`/`metric` 的期望节次、压力与满课概率；`all` 为各天/窗口平均。
- 周次过滤与降级：不同课程周次交集；`weeks=[]` 按全学期计入（`default_total_weeks`）。
- 空计划：全部组合、全部周次均为 0。
- 空 `PlanSettings.periods`：序列不依赖作息，仍正常返回。
- 与压力公式一致性：直接对照 `analysis._stress` 的返回值（含连续节次与跨校区变化）；课表来源（p=1）下 `day=all, period=all` 的 `periods`/`stress` 与 `analyze_plan(...).weeks` 逐点相等。
- 不确定课程：`capacity=2, remaining=1` 时期望节次 1.0、期望压力 1.75。
- 确定性与有限性：重复调用 `model_dump` 一致；所有值 `math.isfinite` 且非 NaN。
- API：`GET /api/plans/{id}/series` 的 200、过滤参数、401 未登录、404 计划不存在、400 非法维度，以及调用后计划未被改写。

## 关系

### 调用 / 引用

- `plans.series.build_plan_series`
- `plans.analysis._stress`
- `plans.store`、`routers.plans`
- `config.settings`、`models.schemas`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestDayPeriodMetric` — 日/时段/统计量与 `all` 平均、满课乘积
- `TestWeeks` — 周次过滤与未解析周次
- `TestEmptyAndDefaults` — 空计划、空作息、默认顺序、非法维度
- `TestStressConsistency` — 与压力公式一致、跨校区、不确定课程
- `TestDeterminismAndFiniteness` — 重复调用与无 NaN
- `TestSeriesApi` — 周序列端点

### 辅助

- `make_settings` / `make_item` / `make_plan` / `find_series` / `one_day_periods`

## 被依赖

<!-- 无已知消费者 -->
