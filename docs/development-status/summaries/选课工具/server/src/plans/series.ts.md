# 选课工具/server/src/plans/series.ts

## 功能

模拟课表周序列（任务 012 s4），移植原 Python `plans/series.py`（任务 010 s4）：

- 只读、确定性的 day × period × metric 周序列：day 为 all/1-7，period 为 all/morning/afternoon/evening，metric 为 stress/periods/full_probability。
- 周次取 `1..maxWeek`，按课程周次过滤；未解析周次按全学期计入。
- `all` 维为各星期 / 各窗口平均值；`periods` 为窗口期望节次；`stress` 复用分析引擎权重与连续/跨校区口径；`full_probability` 为窗口节次覆盖概率乘积（all 为 1-8 节）。
- 单课概率与分析引擎一致（余量估算，锁定/必选/课表来源视为已选中）；在深拷贝上重算资格，不修改调用方计划。
- 维度参数支持重复或逗号分隔；缺省返回全部 8×4×3 组合；非法维度抛错。
- 数值四舍五入到 4 位，NaN/Inf 与 -0.0 归一为有限值；不访问教务、不使用随机数。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `PlanSeries`/`PlanSeriesResponse` 等。
- `选课工具/server/src/plans/analysis.ts` — `selectionProbability`。
- `选课工具/server/src/plans/eligibility.ts` — `applyEligibility`。
- `选课工具/server/src/plans/weeks.ts` — `maxWeek`。

### 被依赖

- 计划路由 `/api/plans/{id}/series`（s6）。
- `选课工具/server/tests/plans.series.test.ts` — 维度、窗口、平均、确定性与有限性用例。

## 关键词

### 导出

- `buildPlanSeries`
- `DAY_ALL`、`PERIOD_ALL`、`VALID_DAYS`、`VALID_PERIODS`、`VALID_METRICS`

### 语义

- 确定性 / all 平均 / 覆盖概率乘积 / 非法维度抛错 / 无 NaN

## 被依赖

<!-- 无已知消费者 -->

