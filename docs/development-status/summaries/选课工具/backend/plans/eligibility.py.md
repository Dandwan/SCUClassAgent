# plans/eligibility.py

## 功能

选课资格启发式判定（任务 005，任务 007 s2 改为两层）。依据现有数据给出每门课的 `selectable` 与原因：

- 硬性不可选（改变 `selectable`）：可选目录课程 `remaining <= 0`；与计划内其他课程在至少一周内同天节次重叠。
- 软提示（不改变 `selectable`）：专业限制、年级、校区、必选课程名、希望/规避词条、兴趣/不感兴趣方向、志愿式选课与限制说明原文。
- 专业限制：`restriction` 含「限/仅限/只限/面向」且含专业/学院/系/方向语义时，用 `settings.my_major` 与开课院系做包含匹配；不匹配或未填写只写提示，不翻转 `selectable`。
- 校区：用户与课程校区文本相等视为本校区；不相等或任一方缺失时只给提示，不伪造结论。
- 词条匹配：`早八` 对应 1-2 节、`晚课` 对应 9-12 节、`本校区` 按校区文本；其余词条只对课程名、类别、院系做包含匹配，无法判断的偏好（给分、作业、考勤等）不产生结论。
- 原因列表去重且顺序固定：硬事实 → 专业 → 年级 → 校区 → 必选课程 → 希望/规避词条 → 兴趣方向 → 志愿式。

`force` 由调用方处理：本模块只判定，强制加入由路由/分析决定是否绕过。

## 关系

### 调用 / 引用

- `models/schemas.py` — `PlanItem`、`PlanSettings`、`PlanItemEligibility`

### 被导入

- `routers/plans.py` — 加课时 `evaluate_item`
- `plans/analysis.py` — `apply_eligibility`、`build_eligibility`
- `plans/tools.py` — 预览、加课与优化候选过滤

## 关键词

### 常量

- `_EARLY_PERIODS` / `_EVENING_PERIODS` — 早八 1-2 节、晚课 9-12 节

### 函数

- `evaluate_item(item, items, settings)` — 返回 `(selectable, reasons)`
- `apply_eligibility(items, settings)` — 就地写入每门课资格字段
- `build_eligibility(items, settings, probabilities)` — 构造 `PlanItemEligibility` 列表
- `_remaining_reasons` / `_conflict_reasons` — 硬性判定
- `_major_reasons` / `_grade_reasons` / `_campus_reasons` — 软提示
- `_required_course_reasons` / `_tag_reasons` / `_direction_reasons` — 词条软提示
- `_tag_matches` / `_course_text` / `_occupied_periods` / `_unique` — 匹配与去重辅助

## 审查修复（s5）

- 新增 `_grade_reasons`：`restriction` 含年级语义时，按 `my_grade` 给出软提示（未设置/不匹配），不改变可选性。

## 任务 007 s2（两层判定）

- 专业限制不再翻转 `selectable`；只有余量与计划内时间冲突是硬性不可选。
- 新增校区、必选课程、希望/规避词条、兴趣方向的可解释软提示，统一去重并保持固定顺序。
- 无法从数据判断的偏好不生成结论，避免把启发式提示写成确定事实。

## 被依赖

<!-- 无已知消费者 -->
