# 选课工具/server/src/plans/analysis.ts

## 功能

模拟课表分析引擎（任务 012 s4），移植原 Python `plans/analysis.py`：

- 单课「余量估算」概率（任务 014 s3 与课程概率同口径）：`schedule`/`forced`/`locked`/`required` 视为 1.0；不可选为 0.0；容量 <=0 为 0.0；直选式按余量正负取 1/0；其余取 `clamp(remaining / enrolled, 0, 1)`，`enrolled <=0` 时用 `capacity - remaining` 回退估算，回退后仍 <=0 才返回 1.0。
- 固定种子 42 的自实现 PRNG（Mulberry32）做蒙特卡洛；同一输入重复调用结果一致（`generated_at` 除外），数值不要求与 Python 逐位相同。
- 逐日输出期望课时、课时 P80、期望压力、压力 P80、1-8 节满课概率、午休/晚餐/过夜自由分钟与午觉充足概率。
- 压力为可解释加权模型（每节、早课、晚课、连续段、跨校区），权重来自 `PlanSettings.stress_weights`。
- 周次折线按课程周次过滤（未解析按全学期），每周重新起 PRNG；冲突检测独立于概率；逐门资格与概率由 `eligibility` 生成。
- 跨校区相邻课程（不同校区、周次重叠、不重叠节次）间隔小于 `campus_transfer_minutes` 时追加 notes。
- 每 200 次迭代 `await setImmediate` 让出事件循环；`yieldEvery`/`onYield` 可注入以便测试分片。输出中的 NaN/Infinity 归一为 0。
- 迭代次数必须为 1-5000 的整数，否则抛错。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 默认 12 节作息。
- `选课工具/server/src/models/schemas.ts` — 分析结果与输入类型。
- `选课工具/server/src/plans/eligibility.ts` — 资格重算与逐门结果。
- `选课工具/server/src/plans/weeks.ts` — `maxWeek`。

### 被依赖

- `选课工具/server/src/plans/series.ts` — 复用 `selectionProbability` 与压力口径。
- `选课工具/server/tests/plans.analysis.test.ts`、`plans.series.test.ts` — 概率、压力、窗口、周次、冲突与分片用例。

## 关键词

### 导出

- `analyzePlan`、`selectionProbability`、`computeStress`
- `RANDOM_SEED`、`MIN_ITERATIONS`、`MAX_ITERATIONS`、`ANALYSIS_YIELD_INTERVAL`
- `AnalyzeOptions`

### 性能 / 安全

- 固定种子可复现 / 分片让出事件循环 / 非有限值归一 / 只读不联网

## 被依赖

<!-- 无已知消费者 -->

