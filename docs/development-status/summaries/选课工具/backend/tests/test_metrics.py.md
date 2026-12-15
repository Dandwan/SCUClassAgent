# tests/test_metrics.py

## 功能

派生指标单元测试（提案 T1）。覆盖：

- 空计划：7 天全部 `free_day`/`evening_free`，汇总为零。
- 早课 1-2 节、晚课 9-12 节的节数统计与最早/最晚节次。
- 单日混合节次（1/5/9）的边界与 `evening_free`。
- 周次过滤：指定周只统计该周生效课程；周次未解析课程在所有周计入。
- 总学分累加、多课程汇总与空闲星期列表。
- 重叠课程时间段去重，不重复计算占用节次。

## 关系

### 调用 / 引用

- `plans.metrics.compute_metrics`
- `models/schemas.py` — 构造 `PlanItem`、`TimeSlot`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestEmptyPlan` — 空计划
- `TestEarlyAndLate` — 早/晚课与最早/最晚节次
- `TestWeekFiltering` — 周次过滤
- `TestAggregation` — 学分与多课程汇总

### 辅助

- `make_item(code, slots, weeks, credit, name)`

## 被依赖

<!-- 无已知消费者 -->

