# 选课工具/server/src/plans/optimizer.ts

## 功能

通用确定性优化器（任务 012 s6），移植原 Python `plans/optimizer.py`：

- 纯函数，不读写存储、不发起网络请求；`apply` 写回由 `plans/tools.ts` 负责。
- `optimize(candidates, constraints)`：按偏好得分降序（同分按课程号/课序号）做「贪心 + 剪枝」。
- 硬约束：`forbidden_periods`（星期键为字符串，内部转数字）、`max_early`（1-2 节合计）、`max_late`（9-12 节合计）、`min_credit`/`max_credit`、同课程号只取一个课序号、与已选课程的时间冲突（周次重叠判定，任一方周次未解析视为任意周）。
- 软目标：`preferred_categories`（匹配类别或类别2）、`preferred_keywords`（课程名小写包含）、热度代理 `(capacity - remaining)/capacity`，权重默认 category=2.0 / keyword=1.5 / popularity=1.0，可用 `weights` 覆盖非负数值。
- `feasible`：学分下限未满足或上下限冲突时置 false；即使不可行也返回已选部分。notes 恒定声明「不保证全局最优」，并说明剪枝数量与空候选。
- `findConflicts(items)`：两两列出首个共享星期上的重叠节次，供预览与优化复用。
- 得分与学分按 half-even 四舍五入；结果确定可复现。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `OptimizeConstraints` / `OptimizeResult` / `PlanConflict` / `PlanItem`。
- `选课工具/server/src/plans/metrics.ts` — 选中组合的派生指标。

### 被导入

- `选课工具/server/src/plans/tools.ts` — 计划优化与写回。
- `选课工具/server/tests/plans.optimizer.test.ts` — 硬约束、可行性与打分用例。

## 关键词

### 导出

- `optimize` — 候选 + 约束 → `OptimizeResult`
- `findConflicts` — 两两时间冲突
- `DEFAULT_WEIGHTS` — 默认打分权重

### 规则

- 贪心 + 剪枝 / 确定性排序 / 周次重叠视为冲突 / 同课程号唯一 / 不可行仍返回部分 / notes 非最优说明

## 被依赖

<!-- 无已知消费者 -->

