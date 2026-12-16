# 选课工具/server/tests/plans.metrics.test.ts

## 功能

`plans/metrics.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_metrics.py` 全部用例：

- 空计划全天空闲；早课/晚课节次统计与最早/最晚节次；混合日边界。
- 按周次过滤与未解析周次计入所有周。
- 总学分与多课程汇总、自由星期、重叠时段不重复计数。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/metrics.ts` — 被测算子。

## 关键词

### 用例分组

- 空计划 / 早晚课 / 周次过滤 / 汇总

## 被依赖

<!-- 无已知消费者 -->

