# 选课工具/server/tests/routers.ai.test.ts

## 功能

AI 路由测试（任务 012 s9），语义对齐 `backend/tests/test_ai_agent.py` 的 SSE 端点断言，并补齐 provider 路由状态码：

- SSE：`POST /ai/chat` 按顺序输出 `event: start/delta/done` 且响应不含假 Key；空消息请求体返回 422。
- ask_user：回答不存在会话 404、存在但无 pending 409、pending 时再次聊天 409；回答恢复后输出 `done` 且二次回答 409；`DELETE /ai/conversations/{id}` 清空内存会话并返回 `deleted`。
- 上游：列表脱敏且不含 Key、空更新 400「没有可更新的字段」、未知上游 PATCH/DELETE/activate 均 404、连接测试缺目标 400、注入 fetch 时识别原生 tools、主密钥路径不可用导致新建上游 500 且文案可读。
- 依赖注入临时 provider 配置、临时计划存储、假流、mock 会话与探测 fetch；不联网、不使用真实 API Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/ai.ts` — 被测路由。
- `选课工具/server/src/ai/agent.ts` — 会话状态与假流类型。
- `选课工具/server/src/ai/providers.ts` — 临时上游创建/启用与配置选项。
- `选课工具/server/src/plans/{store,tools}.ts` — Agent 依赖中的临时计划层。
- `选课工具/server/src/app.ts` — `createBaseApp` 提供统一错误处理。
- `vitest`、`node:fs/promises`、`node:os`、`node:path`、全局 `Response`（注入 fetch）。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- 假流不联网 / 临时目录 / 响应与列表不含 Key / 主密钥失败返回 500 可读文案

## 被依赖

<!-- 无已知消费者 -->

