# plans/optimizer.py

## 功能

通用确定性优化器（任务 006 s1）。输入候选 `PlanItem` 列表与 `OptimizeConstraints`，输出满足硬约束的课程组合、派生指标、偏好得分与说明。纯函数，不读写存储、不发起网络请求。

算法与口径：

- 硬约束：周次/节次冲突、`forbidden_periods`、`max_early`、`max_late`、`min_credit` / `max_credit`。
- 软目标：`preferred_categories`、`preferred_keywords`、热度代理（`(capacity - remaining) / capacity` 的需求占比）按 `weights` 加权累加；缺省权重为 category 2.0 / keyword 1.5 / popularity 1.0。
- 候选按得分降序、同分按课程号/课序号排序，依次贪心加入；同一课程号只取一个课序号。
- 剪枝：课程重复、禁用时段、早/晚课节数超限、学分超上限、与已选课程时间冲突的候选直接跳过。
- 结果确定、可复现；贪心不保证全局最优，`notes` 始终附带该说明。
- `min_credit` 不满足时返回 `feasible=False` 并说明缺口；下限大于上限时直接判定不可行。

## 关系

### 调用 / 引用

- `models/schemas.py` — 使用 `OptimizeConstraints`、`OptimizeResult`、`PlanConflict`、`PlanItem`
- `plans/metrics.py` — `compute_metrics` 计算选中组合指标

### 被导入

- `plans/tools.py` — `optimize_plan` 调用 `optimize`；预览调用 `find_conflicts`
- `tests/test_optimizer.py` — 单元测试直接调用

## 关键词

### 常量

- `DEFAULT_WEIGHTS` — 缺省偏好权重
- `_EARLY_PERIODS` / `_EVENING_PERIODS` / `_MAX_PERIOD` — 早/晚课与节次上限

### 函数

- `optimize(candidates, constraints)` — 贪心 + 剪枝的优化入口
- `find_conflicts(items)` — 列出两两时间冲突（附带星期与重叠节次）
- `_conflict(first, second)` — 两门课程在共享周内的首个节次冲突
- `_violates_forbidden(item, forbidden)` — 禁用时段判定
- `_score(item, constraints, weights)` — 类别/关键词/热度代理打分
- `_effective_weights(constraints)` — 合并默认与调用方权重（忽略负值）
- `_periods_by_weekday` / `_early_count` / `_late_count` / `_weeks_overlap` / `_ident` — 辅助

## 被依赖

<!-- 无已知消费者 -->

