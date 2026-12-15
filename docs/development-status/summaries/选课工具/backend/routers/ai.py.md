# routers/ai.py

## 功能

AI 上游设置与 Agent 对话 API，统一挂在 `/api` 下，响应沿用 `{success, data, error}`：

- `GET /ai/providers` — 当前客户端上游列表（脱敏，仅 `has_api_key`）
- `POST /ai/providers` — 新建上游，API Key 加密落盘
- `PATCH /ai/providers/{id}` — 更新名称/地址/模型/Key（空字符串表示清除 Key）
- `DELETE /ai/providers/{id}` — 删除上游；删除 active 后允许无 active
- `POST /ai/providers/{id}/activate` — 启用指定上游（单 active）
- `POST /ai/providers/test` — 用已保存上游或临时配置做一次最小 chat/tools 探测
- `POST /ai/chat` — 发起一轮 Agent 对话，返回 SSE 流（conversation_id 缺省时生成）
- `POST /ai/conversations/{id}/answer` — 回答 pending 的 ask_user 并恢复 SSE 流
- `DELETE /ai/conversations/{id}` — 重置会话（含 pending 与最近工具结果）

客户端标识复用 `plans.store.get_client_id`（优先 `X-Client-Id`，缺失回退浏览器会话 id）。连接测试强制模型调用无副作用的 `noop` 工具；HTTP 200 且响应含 `tool_calls` 判定支持原生 tools。超时、HTTP 错误等转换为可读中文，不回传上游原始响应体，响应、错误与日志均不含 Key 或密文。错误码：400 缺少参数/无更新字段/无 Key，404 上游不存在/会话不存在，409 会话有 pending 问题或重复回答，500 密钥处理失败。

Agent 对话部分（任务 006 s4）用 `StreamingResponse` 手写 SSE，不新增依赖：
`_sse`/`_sse_stream` 把 `agent` 的事件字典序列化为 `event:/data:`；事件类型为
`start`、`delta`、`tool_call`、`tool_result`、`ask_user`、`done`、`error`。
`_jw_client_getter` 按当前浏览器会话惰性获取已登录教务客户端，供课程检索类
工具使用；未登录时由工具返回可读错误。流内异常统一转为 `error` 事件。

## 关系

### 调用 / 引用

- `ai/providers.py` — 上游 CRUD、激活、内部配置读取
- `ai/agent.py` — `prepare_chat`/`start_chat`/`prepare_answer`/`resume_chat`/`reset_conversation`、`AskUserAnswer`、`AgentError`
- `ai/crypto.py` — `CryptoError`
- `plans/store.py` — `get_client_id`、`get_session_id`
- `proxy/session.py` — `client_manager`、`is_logged_in`（课程工具会话）
- `httpx` — 连接测试（异步客户端，15 秒超时）

### 被导入

- `main.py` — 挂载 `ai.router`（`prefix="/api"`）
- `tests/test_ai_providers.py` — 挂载路由做上游端点测试（mock httpx）
- `tests/test_ai_agent.py` — 挂载路由做 SSE/askUser 端点测试（假流）

## 关键词

### 函数

- `list_providers` / `create_provider` / `update_provider` / `delete_provider` / `activate_provider` — CRUD 端点
- `test_provider(request, body)` — POST /ai/providers/test
- `_probe_tools(base_url, model, api_key)` — 最小 chat/tools 探测
- `_probe_payload(model)` — 强制 `noop` 工具调用请求体
- `_has_tool_call(payload)` — 判定响应是否含工具调用
- `_resolve_test_target` — 合并已保存配置与临时覆盖
- `chat(request, body)` — POST /ai/chat，SSE 流
- `answer_question(request, conversation_id, body)` — POST /ai/conversations/{id}/answer
- `reset_conversation(request, conversation_id)` — DELETE /ai/conversations/{id}
- `ChatRequest` — conversation_id + message
- `_sse` / `_sse_stream` / `_SSE_HEADERS` — 手写 SSE 序列化与异常兜底
- `_jw_client_getter(request)` — 惰性获取已登录教务客户端
- `_ok` / `_error` — 统一响应包装

## 任务 006 s4（Agent 对话）

- 新增 `/ai/chat`、`/ai/conversations/{id}/answer`、`DELETE /ai/conversations/{id}`。
- SSE 事件：`start`、`delta`、`tool_call`、`tool_result`、`ask_user`、`done`、`error`；手写 `StreamingResponse`，无新依赖。
- 聊天前校验 pending 问题，存在则 409；answer 前由 `agent.prepare_answer` 原子消费问题，重复/并发回答 409，会话不存在 404。
- 流内 `AgentError` 与兜底异常都转成可读 `error` 事件，不泄漏 Key 或堆栈。

## 被依赖

<!-- 无已知消费者 -->

