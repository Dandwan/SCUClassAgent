# tests/test_optimizer.py

## 功能

通用优化器单元测试（提案 T2）。覆盖：

- 硬约束：`forbidden_periods`、`max_early=0`、`max_late=0`、`max_credit`、时间冲突只保留高分课程、同一课程号只取一个课序号。
- 可行性：`min_credit` 不满足返回不可行并说明；可行时通过；下限大于上限直接不可行；空候选。
- 偏好打分：关键词匹配、热度代理（需求占比高者优先）。
- 确定性：相同输入两次调用得到相同选择与得分。
- `notes` 始终声明「不保证全局最优」。

## 关系

### 调用 / 引用

- `plans.optimizer.optimize`、`find_conflicts`
- `models/schemas.py` — 构造 `PlanItem`、`TimeSlot`、`OptimizeConstraints`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestHardConstraints` — 硬约束与剪枝
- `TestFeasibility` — 学分边界与无解
- `TestScoring` — 偏好打分、确定性与说明

### 辅助

- `make_item(...)` / `ids(items)`

## 被依赖

<!-- 无已知消费者 -->

