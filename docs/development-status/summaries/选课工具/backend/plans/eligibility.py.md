# plans/eligibility.py

## 功能

选课资格启发式判定（任务 005）。依据现有数据给出每门课的 `selectable` 与原因：

- 硬性不可选：可选目录课程 `remaining <= 0`；与计划内其他课程在至少一周内同天节次重叠。
- 专业限制：`restriction` 含「限/仅限/只限/面向」且含专业/学院/系/方向语义时，用 `settings.my_major` 与开课院系做包含匹配；未填写专业只提示「未校验」，不据此判不可选。
- 软提示：志愿式选课、限制说明原文；不改变 `selectable`。
- 不把年级解析为硬性条件。

`force` 由调用方处理：本模块只判定，强制加入由路由/分析决定是否绕过。

## 关系

### 调用 / 引用

- `models/schemas.py` — `PlanItem`、`PlanSettings`、`PlanItemEligibility`

### 被导入

- `routers/plans.py` — 加课时 `evaluate_item`
- `plans/analysis.py` — `apply_eligibility`、`build_eligibility`

## 关键词

### 函数

- `evaluate_item(item, items, settings)` — 返回 `(selectable, reasons)`
- `apply_eligibility(items, settings)` — 就地写入每门课资格字段
- `build_eligibility(items, settings, probabilities)` — 构造 `PlanItemEligibility` 列表
- `_conflict_reasons` / `_remaining_reasons` / `_major_reasons` — 分类判定

## 审查修复（s5）

- 新增 `_grade_reasons`：`restriction` 含年级语义时，按 `my_grade` 给出软提示（未设置/不匹配），不改变可选性。

## 被依赖

<!-- 无已知消费者 -->

