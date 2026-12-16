# 选课工具/server/src/plans/metrics.ts

## 功能

模拟课表派生指标（任务 012 s4），移植原 Python `plans/metrics.py`：

- `computeMetrics(items, week?)` 只读、确定性统计逐日被占用节次。
- 早课按 1-2 节、晚课按 9-12 节计数；给出最早/最晚节次、`evening_free`、`free_day`。
- 汇总 `evening_free_weekdays`、`free_weekdays`、`total_early`、`total_late` 与 `total_credit`。
- 给定 `week` 时只统计该周生效课程；课程周次为空视为全学期生效。
- 重叠时段按集合合并，不重复计数；总学分 half-even 保留 2 位。
- 不依赖 `PlanSettings` 或作息钟点。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `PlanItem`/`PlanMetrics`/`DayMetrics` 类型。

### 被依赖

- 计划工具层、预览与优化器（后续阶段）。
- `选课工具/server/tests/plans.metrics.test.ts` — 指标用例。

## 关键词

### 导出

- `computeMetrics`

### 语义

- 逐日占用 / 早课晚课 / 周次过滤 / 集合去重 / 汇总

## 被依赖

<!-- 无已知消费者 -->

