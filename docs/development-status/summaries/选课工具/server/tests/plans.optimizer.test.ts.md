# 选课工具/server/tests/plans.optimizer.test.ts

## 功能

通用优化器的 Vitest 用例（任务 012 s6），逐条移植原 Python `tests/test_optimizer.py`：

- 硬约束：禁用时剪枝、`max_early=0` 排除早课、`max_late=0` 排除晚课、`max_credit` 限制、冲突保留高分、同课程号只取一个课序号。
- 可行性：学分不足、刚好满足、下限大于上限、空候选。
- 打分：关键词偏好、热度代理、确定性输出（排除 metrics 后深度相等）、notes 恒定非最优说明。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/optimizer.ts` — 被测算子。
- `选课工具/server/src/models/schemas.ts` — 约束与计划项 zod 构造。

## 关键词

### 用例分组

- 硬约束 / 可行性 / 打分 / 确定性

## 被依赖

<!-- 无已知消费者 -->

