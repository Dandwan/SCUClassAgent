# 选课工具/server/src/lib/errors.ts

## 功能

可读错误类型与统一错误语义。`AppError` 携带 HTTP 状态码、错误码、可选 details 与 cause；默认 4xx 暴露 message、5xx 隐藏内部细节。提供 `badRequest` / `unauthorized` / `forbidden` / `notFound` / `conflict` / `unprocessable` / `upstreamError` 等构造器与 `isAppError`、`errorMessage` 帮助函数。业务模块抛 `AppError`，由 `app.ts` 转换为 `{ success:false, error }`。

## 关系

### 被依赖

- `选课工具/server/src/app.ts` — 错误处理
- `选课工具/server/src/lib/http.ts` — 上游超时/连接错误映射
- `选课工具/server/tests/app.test.ts` — 错误响应用例

## 关键词

### 类

- `AppError` — 状态码、code、details、expose、cause

### 函数

- `isAppError(error)` / `errorMessage(error)` — 类型守卫与消息提取
- `badRequest` / `unauthorized` / `forbidden` / `notFound` / `conflict` / `unprocessable` / `upstreamError` — 常用错误构造

## 被依赖

<!-- 无已知消费者 -->

