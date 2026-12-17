# 选课工具/server/tests/plans.series.test.ts

## 功能

`plans/series.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_plan_series.py` 的纯序列用例：

- day × period × metric 单日指标、时段窗口、满课概率乘积、day=all 平均值。
- 周次过滤与未解析周次计入所有周。
- 空计划全 0、空作息设置、默认序列顺序、非法维度抛错。
- 与分析引擎压力公式/周次折线逐点一致、跨校区惩罚、不确定课程期望值。
- 重复调用一致、数值有限。
- 任务 014 s3：`plans/analysis.ts` 的选中概率统一为「余量 ÷ 已选人数，`enrolled` 缺失时用 `capacity - remaining` 回退」。为使既有 `capacity=2, remaining=1 → p=0.5` 用例保持原意，fixture 显式补 `enrolled=2`；这是测试夹具口径调整，不是产品代码行为变化。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/series.ts` — 被测算子。
- `选课工具/server/src/plans/analysis.ts` — 一致性对比。

## 关键词

### 用例分组

- 维度 / 窗口 / 周次 / 空态 / 压力一致性 / 确定性

### 说明

- 原文件中的 `TestSeriesApi`（端点用例）留待 s6 计划路由阶段移植。

## 被依赖

<!-- 无已知消费者 -->

