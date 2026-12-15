# plans/metrics.py

## 功能

模拟课表派生指标（任务 006 s1）。从 `PlanItem` 列表做只读、确定性的节次占用统计，供预览、指标端点、优化器与后续 Agent 工具复用。指标只关心「哪些节次被占用」，不依赖作息钟点，因此不需要 `PlanSettings`。

口径：

- 早课为 1-2 节，晚课为 9-12 节；计数单位为「被占用的节次」。
- `evening_free` 表示该天 9-12 节无课；`free_day` 表示该天完全无课。
- `occupied_periods` 为当天所有课程时间段（含 duration 展开）的去重并集，同一天重叠课程不会重复计数。
- `week` 给定时只统计该周生效的课程；周次未解析（`weeks=[]`）的课程按全学期计入。

## 关系

### 调用 / 引用

- `models/schemas.py` — 使用 `PlanItem`、`DayMetrics`、`PlanMetrics`

### 被导入

- `plans/tools.py` — 预览与指标端点调用 `compute_metrics`
- `plans/optimizer.py` — 优化结果附带 `compute_metrics(selected)`
- `tests/test_metrics.py` — 单元测试直接调用

## 关键词

### 常量

- `_EARLY_PERIODS` — 早课节次（1-2）
- `_EVENING_PERIODS` — 晚课节次（9-12）
- `_MAX_PERIOD` — 节次上限（12）

### 函数

- `compute_metrics(items, week=None)` — 计算逐日占用、早/晚课节数、最早/最晚节次与汇总
- `_active_in_week(item, week)` — 周次过滤（未解析周次视为全学期）
- `_occupied_by_weekday(items)` — 按星期聚合去重后的节次集合

## 被依赖

<!-- 无已知消费者 -->

