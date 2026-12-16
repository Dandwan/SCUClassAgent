# 选课工具/server/tests/plans.eligibility.test.ts

## 功能

`plans/eligibility.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_eligibility.py` 全部用例：

- 余量硬性（目录满员不可选、课表来源忽略零余量）。
- 专业/年级只作软提示、容量措辞不算专业限制、未设置专业/年级提示未校验。
- 时间冲突硬性、周次不重叠不冲突。
- 校区/必选/兴趣/规避词条软提示、无法判断不伪造、去重保序。
- 只有余量与冲突会阻断。
- 强制课程分析概率为 1、未强制不可选概率为 0。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/eligibility.ts` — 被测算子。
- `选课工具/server/src/plans/analysis.ts` — 强制/未强制概率用例。

## 关键词

### 用例分组

- 余量 / 专业 / 年级 / 冲突 / 软提示 / 强制分析

## 被依赖

<!-- 无已知消费者 -->

