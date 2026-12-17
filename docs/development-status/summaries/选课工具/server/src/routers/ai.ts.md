# 选课工具/server/src/routers/ai.ts

## 功能

AI 上游设置与 Agent 对话 API（任务 012 s9），对齐原 Python `routers/ai.py`，Fastify 插件：

- 上游：`GET/POST /ai/providers`、`POST /ai/providers/test`、`PATCH/DELETE /ai/providers/{id}`、`POST /ai/providers/{id}/activate`；响应统一 `{success,data,error}`，列表脱敏，新建/更新加密失败返回 500「API Key 加密保存失败…」，解密失败 500「API Key 解密失败…」，空更新 400，未知上游 404，非法请求体由全局 zod 处理为 422。
- 连接测试：`POST /ai/providers/test` 用 `resolveTestTarget` + `probeTools` 做最小 chat/tools 探测；缺 base_url/model 或缺 Key 返回 400，结果不含上游原始响应与 Key；可注入 `probeFetch`/超时，测试不联网。
- 对话：`POST /ai/chat` 先 `prepareChat`（pending 时 409），再以 SSE 返回 `start/delta/tool_call/tool_result/ask_user/done/error`；`POST /ai/conversations/{id}/answer` 原子消费 pending（404/409），`DELETE /ai/conversations/{id}` 清空会话。
- SSE：`Readable.from(async generator)` 输出 `event: <name>\ndata: <json>\n\n`，头 `text/event-stream; charset=utf-8` 与 `no-cache`/`keep-alive`/`X-Accel-Buffering: no`；`AgentError` 转 `error` 事件，未知异常记录后返回通用错误。客户端断开监听 `reply.raw` 的 `close`（不能监听 `request.raw`：POST 请求体读完即触发 close，会提前销毁流并产生 500），仅当 `!reply.raw.writableFinished` 且流未销毁时 `destroy()`；同时给可读流绑定 `error` 处理，只记录日志（不含 Key/堆栈），避免错误冒泡为 Fastify 的 JSON 响应。
- 客户端标识：合法 `X-Client-Id` 优先，否则回退签名 `sid`（`ensureSessionId`）；教务客户端 getter 在返回 SSE 前解析 sessionId，未登录工具返回可读错误而不是 401。
- 依赖通过 `AiRoutesOptions` 注入 provider 配置选项、Agent 运行时依赖（假流、临时计划/评价库）、探测 fetch 与会话管理器，测试无需真实上游/教务。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/agent.ts` — `startChat`/`resumeChat`/会话状态与错误类型。
- `选课工具/server/src/ai/providers.ts` — CRUD、`probeTools`、`resolveTestTarget`、错误类型。
- `选课工具/server/src/ai/crypto.ts` — `CryptoError` 映射 500。
- `选课工具/server/src/lib/sse.ts` — `encodeSseEvent`。
- `选课工具/server/src/lib/errors.ts` — 日志错误消息。
- `选课工具/server/src/proxy/session.ts` — 默认 `clientManager`。
- `选课工具/server/src/routers/proxy.ts` — `ensureSessionId`。
- `zod` — 聊天与回答请求体校验。

### 被依赖

- `选课工具/server/src/app.ts`（s10 装配时将注册）。
- `选课工具/server/tests/routers.ai.test.ts` — SSE 顺序、ask_user 暂停/恢复/409、404/422/500、provider CRUD 与连接测试用例。

## 关键词

### 导出

- `aiRoutes` — `FastifyPluginAsync<AiRoutesOptions>`
- `AiRoutesOptions`、`AiSessionManager`、`AiLogger`
- `getConversation`、`clearAllConversations`（测试辅助）

### 规则

- SSE 事件与字段对齐旧版 / prepareChat 409 / prepareAnswer 原子 404-409 / 监听 `reply.raw` close 且响应未写完才销毁流 / 流错误只记日志 / 不泄漏 Key / 依赖注入可测

## 被依赖

<!-- 无已知消费者 -->

