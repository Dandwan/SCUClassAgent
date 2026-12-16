# 选课工具/server/tests/app.test.ts

## 功能

`app.ts` 的 Vitest 用例（Fastify `inject`）：`GET /api/health` 返回 `{status:"ok"}`、未知 API 返回 JSON 404、`AppError` 转换为状态码与 `{success:false,error}`、5xx `AppError` 不泄露内部消息。

## 关系

### 调用 / 引用

- `选课工具/server/src/app.ts` — createBaseApp
- `选课工具/server/src/lib/errors.ts` — AppError

## 关键词

### 用例分组

- 健康检查 / 404 / 4xx 错误 / 5xx 脱敏

## 被依赖

<!-- 无已知消费者 -->

