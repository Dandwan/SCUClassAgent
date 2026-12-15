# plans/__init__.py

## 功能

模拟课表（计划）包标记。聚合周次解析、计划持久化与课程解析三个子模块，本身不包含运行逻辑。

## 关系

### 被导入

- 由 `plans.weeks`、`plans.store`、`plans.course_resolver` 作为所属包被隐式加载
- `routers/plans.py` — 通过 `from plans import store` 使用包

## 关键词

无（空包标记）

## 被依赖

<!-- 无已知消费者 -->

