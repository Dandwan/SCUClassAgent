# 选课工具/server/tests/schemas.test.ts

## 功能

`models/schemas.ts` 的 Vitest 用例：TimeSlot 边界、CourseInfo 默认值、PlanSettings 旧 JSON 补默认与 periods 12 节校验、PlanItem 默认/枚举、计划名称去除空格与空名拒绝、PlanItemPatchRequest 默认 null、PlanSeries 维度枚举、PlanAnalysis 迭代上限、版本来源枚举、评价库默认值、ApiResponse/PaginatedData 包装、AI 供应商校验与 ChatRequest/AskUserAnswer 默认值。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — 契约 schema

## 关键词

### 用例分组

- 基础模型 / 计划模型 / 评价库模型 / 通用响应与 AI 契约

## 被依赖

<!-- 无已知消费者 -->

