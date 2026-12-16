# 选课工具/server/tests/plans.courseResolver.test.ts

## 功能

课程解析转换的 Vitest 用例（任务 012 s6）：

- `courseToItem`：目录来源保留 capacity/enrolled/remaining、`prefab=false`、周次解析、`snapshot_at` 时区后缀。
- `scheduleCourseToItem`：课表来源容量置 0、复制 `course_property`、含「必修」即 `prefab=true`、空周次描述降级为 `[]`。

## 关系

### 调用 / 引用

- `选课工具/server/src/plans/courseResolver.ts` — 被测算子。
- `选课工具/server/src/models/schemas.ts` — `CourseInfo` / `ScheduleCourse` 构造。

## 关键词

### 用例分组

- 目录来源 / 课表来源 / 预制 / 容量规则

## 被依赖

<!-- 无已知消费者 -->

