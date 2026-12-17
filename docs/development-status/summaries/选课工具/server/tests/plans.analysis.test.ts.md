# 选课工具/server/tests/plans.analysis.test.ts

## 功能

`plans/analysis.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_analysis.py` 的纯分析用例，并新增分片与边界用例：

- 单课概率：课表来源、目录余量 0/一半、容量为 0 时余量正负、锁定/必选。
- 任务 014 s3：直接断言 `selectionProbability` 的统一口径 —— `capacity=50, remaining=1, enrolled=0 → 1/49 ≈ 2%`、`enrolled=10, remaining=5 → 0.5`（真实人数优先于回退）、直选按余量正负、容量 0 始终 0；「余量一半」用例补充显式 `enrolled=2` 保持 p=0.5。
- 满课 1-8 节定义；压力权重公式与跨校区惩罚。
- 午休/晚餐/过夜窗口、任一端缺失为空、过夜不小于 0。
- 周次折线过滤与解析失败全学期提示；共享周次冲突、周次不相交、未解析周次视为全学期。
- 缺失数据提示、空计划提示、固定种子可复现、迭代次数校验。
- 新增：`yieldEvery`/`onYield` 分片让出事件循环；全同概率多次调用数值有限且可复现。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/analysis.ts` — 被测算子。

## 关键词

### 用例分组

- 概率 / 满课 / 压力 / 窗口 / 周次 / 冲突 / 可复现 / 分片

### 说明

- 原文件中的 `TestAnalysisApi`（FastAPI TestClient 端点用例）留待 s6 计划路由阶段移植，本阶段不实现路由。

## 被依赖

<!-- 无已知消费者 -->

