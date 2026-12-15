# plans/weeks.py

## 功能

周次解析与最大周次推导。把教务自由文本 `week_desc` 做确定性解析，返回（升序去重周次列表, 是否成功）。支持 `1-16周`、`1-8,10-16周`、`第1-16周`、`1,3,5-9周`、全角数字/逗号/破折号、`单周`/`双周`/`(单)`/`(双)`、无「周」字但含数字范围的文本。

解析失败、空文本、无数字、反向区间、单双周标记冲突、周次越界（0 或 >60）均返回 `([], False)`，绝不猜测或按全学期静默计算。

## 关系

### 调用 / 引用

- `config.py` — `max_week` 无数据时读取 `default_total_weeks`

### 被导入

- `plans/course_resolver.py` — 转换课程时填充 `weeks`
- `plans/store.py`（经 course_resolver）— 计划课程项周次

## 关键词

### 常量

- `_TRANSLATION` — 全角数字/标点 → 半角映射
- `_WEEK_TOKEN` — 周次或 a-b 范围正则
- `_MAX_WEEK` — 允许的最大周次（60）

### 函数

- `parse_weeks(week_desc)` — 解析周次文本，返回 `(List[int], bool)`
- `max_week(items)` — 取所有项已解析周次最大值；无可用数据时返回配置的默认总周数
- `_normalize(week_desc)` — 全角转半角
- `_item_weeks(item)` — 兼容 `PlanItem` 与 dict 读取 weeks

## 被依赖

<!-- 无已知消费者 -->

