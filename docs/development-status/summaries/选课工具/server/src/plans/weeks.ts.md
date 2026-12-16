# 选课工具/server/src/plans/weeks.ts

## 功能

周次自由文本解析（任务 012 s4），逐条移植原 Python `plans/weeks.py`：

- 全角数字/标点先归一为半角；识别单个周次、`a-b` 区间与逗号/顿号/分号分隔。
- 「单」「双」同时出现、反向区间、超出 1-60、无数字或空文本一律返回 `[[], false]`，显式降级不猜测。
- `parseWeeks` 返回 `[升序去重周次, 是否成功]`；`maxWeek` 取所有课程项最大周次，无可用周次时回退 `settings.defaultTotalWeeks`（16）。
- 兼容 `PlanItem` 与普通 `{ weeks }` 对象两种输入。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — `defaultTotalWeeks`。

### 被依赖

- `选课工具/server/src/plans/analysis.ts` — 周次折线与全学期降级。
- `选课工具/server/src/plans/series.ts` — 周序列的周次范围。
- `选课工具/server/src/plans/store.ts`（测试注入的课表转换）。
- `选课工具/server/tests/plans.weeks.test.ts` — 解析与最大周次用例。

## 关键词

### 导出

- `parseWeeks`、`maxWeek`、`WeekBearing`

### 语义

- 确定性解析 / 单双周 / 全角归一 / 失败返空 / 不静默按全学期

## 被依赖

<!-- 无已知消费者 -->

