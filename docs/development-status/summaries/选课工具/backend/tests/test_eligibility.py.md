# tests/test_eligibility.py

## 功能

选课资格启发式单元测试（T10）。覆盖：

- 可选目录课程余量为 0 判不可选；真实课表来源忽略 0 余量。
- 专业限制匹配/不匹配；未设置专业只提示；「限选30人」不被误判为专业限制。
- 同天节次重叠且周次相交判冲突；周次不相交不冲突。
- 强制加入的不可选课程在分析中概率为 1；未强制不可选课程概率为 0。

## 关系

### 调用 / 引用

- `plans/eligibility.py` — `evaluate_item`
- `plans/analysis.py` — `analyze_plan`
- `models/schemas.py` — 构造 `PlanItem`、`PlanSettings`、`Plan`

## 审查修复（s5）

- 新增年级软提示测试：`my_grade` 不匹配 → 提示且仍可选；未设置年级 → 提示未校验。

## 被依赖

<!-- 无已知消费者 -->

