# 选课工具/server/src/plans/eligibility.ts

## 功能

选课资格启发式判定（任务 012 s4），逐条移植原 Python `plans/eligibility.py` 的两层判定：

- 硬性条件（改变 `selectable`）：可选目录课程课余量 ≤ 0、与计划内课程时间冲突。
- 软提示（不改变 `selectable`）：专业限制、年级、校区、必选课程名、希望/规避词条、兴趣/不感兴趣方向、志愿式选课与限制说明原文。
- 早八固定 1-2 节、晚课固定 9-12 节、本校区按校区文本相等；其余词条只对课程名/类别/院系做包含匹配，无法判断的偏好不好伪造结论。
- 周次未解析视为「任意周」，避免漏报冲突；原因去重且保持固定顺序。
- `applyEligibility` 就地为课程项写入 `selectable`/`select_reasons`；`buildEligibility` 生成分析结果的逐门资格与概率。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `PlanItem`/`PlanSettings`/`PlanItemEligibility`。

### 被依赖

- `选课工具/server/src/plans/analysis.ts` — 分析前重算资格与结果条目。
- `选课工具/server/src/plans/series.ts` — 周序列复用单课概率前的资格重算。
- `选课工具/server/tests/plans.eligibility.test.ts` — 两层判定与软提示用例。

## 关键词

### 导出

- `evaluateItem`、`applyEligibility`、`buildEligibility`

### 语义

- 硬事实仅余量/冲突 / 软提示可解释 / 早八 1-2 / 晚课 9-12 / 本校区文本相等 / 去重保序

## 被依赖

<!-- 无已知消费者 -->

