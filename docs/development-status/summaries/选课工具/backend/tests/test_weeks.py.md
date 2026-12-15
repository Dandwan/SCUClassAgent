# tests/test_weeks.py

## 功能

周次解析单元测试（提案 T1）。覆盖普通区间、逗号多段、`第` 前缀、单周/双周、括号单双标记、全角数字/标点、无「周」字、空串、乱文本、反向区间、单双冲突、越界周次，以及 `max_week` 取最大值与默认周数回退。

## 关系

### 调用 / 引用

- `plans/weeks.py` — 测试 `parse_weeks`、`max_week`
- `models/schemas.py` — 构造 `PlanItem`
- `config.py` — 校验 `default_total_weeks` 回退

## 关键词

### 类

- `TestParseWeeks` — 解析成功/失败用例
- `TestMaxWeek` — 最大值与默认回退

## 被依赖

<!-- 无已知消费者 -->

