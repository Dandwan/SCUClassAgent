# 选课工具/server/tests/plans.weeks.test.ts

## 功能

`plans/weeks.ts` 的 Vitest 用例（任务 012 s4），移植原 Python `test_weeks.py` 全部用例：

- 简单/逗号/前导「第」/单点混合/全角、单双周与括号单双周、无「周」字。
- 空文本、无法解析、反向区间、单双周冲突、越界（0 与 >60）。
- `maxWeek` 从课程项取最大值、无周次回退 `settings.defaultTotalWeeks`、兼容普通对象。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/weeks.ts` — 被测算子。

## 关键词

### 用例分组

- 解析成功 / 显式失败 / 最大周次

## 被依赖

<!-- 无已知消费者 -->

