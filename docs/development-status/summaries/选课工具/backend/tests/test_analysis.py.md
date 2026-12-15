# tests/test_analysis.py

## 功能

标准库 `unittest` 覆盖分析引擎与分析端点：

- 概率口径：`schedule`/锁定/必选 p=1，`capacity`/`remaining` 边界（0/正、capacity=0），p=0.5 的期望课时。
- 满课判定（1-8 节全占）、压力权重（连续段、校区变化）、三类时间窗口（含过夜跨午夜与 0 下限）。
- 周次折线过滤、解析失败按全学期、冲突（共享周/不相交周/未解析周）。
- `notes`、空计划、迭代次数校验、固定种子可复现（比较时排除 `generated_at`）。
- API：`GET /api/plans/{id}/analysis` 的 200/404 与连续两次调用结果一致。

## 关系

### 调用 / 引用

- `plans.analysis.analyze_plan`
- `plans.store`、`routers.plans`
- `config.settings`、`models.schemas`

### 被导入

- 无；由 `python -m unittest discover -s tests` 发现。

## 关键词

### 测试类

- `TestSelectionProbability` — 概率口径
- `TestFullDay` — 满课判定
- `TestStressWeights` — 压力公式与校区变化
- `TestCampusTransfer` — 换校区用时不足提示（不足/充足/同校区/周次不重叠）
- `TestTimeWindows` — 午休/晚餐/过夜与午觉概率
- `TestWeekFiltering` — 周次折线与降级
- `TestConflicts` — 冲突检测
- `TestNotesAndReproducibility` — notes、空计划、迭代校验、固定种子
- `TestAnalysisApi` — 分析端点

### 辅助

- `make_settings` / `make_item` / `make_plan`

## 任务 007 s1（默认作息更新）

- 时间窗口断言随四川大学默认作息更新：午休 115 分钟（4 节 11:55 → 5 节 13:50）、晚餐 10 分钟（8 节 17:30 → 9 节 17:40）、过夜 80 分钟（12 节 21:55 → 次日 1 节 08:15 − 540）。

## 任务 007 s7（换校区用时）

- `make_settings` 增加 `campus_transfer_minutes` 参数（默认 30）。
- `TestCampusTransfer` 覆盖：间隔不足（1 节 09:00 → 2 节 09:10，10 分钟）在 `notes` 产生含星期/节次/实际间隔/所需用时的提示；间隔充足（1 节 → 3 节，75 分钟）不提示；同校区不提示；周次不重叠不提示。

## 被依赖

<!-- 无已知消费者 -->

