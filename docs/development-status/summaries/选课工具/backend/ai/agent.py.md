# ai/agent.py

## 功能

AI Agent 循环（任务 006 s4）。以 OpenAI 兼容协议调用当前启用上游的
`/chat/completions`，仅使用**原生 tools** 与流式响应，不降级为 JSON 模式。

- 上游调用：`_stream_chat` 用 `httpx.AsyncClient.stream` 读取 SSE，规范化
  `choices[0].delta` 的文本与 `tool_calls` 增量；401/403/404/429/超时/连接错误
  转为可读中文 `AgentError`，错误信息与日志不含 API Key。
- 工具注册表：硬编码白名单 `TOOL_SPECS` / `TOOL_NAMES`，只含课程检索/详情、
  计划 CRUD/批量/替换/patch、计划查询/分析/指标/优化、版本列表/回滚与
  `ask_user`；模块加载时自检名称不含 `select`/`grab`。
- 工具实现：`_HANDLERS` 转调 `plans/tools.py`、`plans/store.py`、
  `plans/course_resolver.py`；写操作统一带 `source="ai"` 与中文 label。
  `search_courses` / 加课 / 替换 / 优化需要登录教务客户端，缺失时返回可读
  工具错误，计划类工具仍可用。
- 循环：`_run_loop` 累积流式 tool_calls、执行工具、把结果写回 tool 消息，
  最多 `settings.ai_agent_max_rounds` 轮；超限发 `error`。
- 上下文控制：工具结果序列化超过 8000 字符时改为截断说明；历史按
  `settings.ai_conversation_history_limit` 截断并尽量从 user 消息开始，
  避免孤立 tool 消息。
- `ask_user`：保存 `PendingQuestion`（含同批未执行的 followups），发
  `ask_user` 事件后暂停；`prepare_answer` 原子消费 pending（重复/并发回答抛
  409）；`resume_chat` 把答案作为 tool 结果写回并继续循环；`discuss=true`
  关闭问题、把用户文本转为普通 user 消息继续讨论。
- 会话：按 `(client_id, conversation_id)` 存内存，含消息、`active_plan_id`、
  pending 问题与最近工具结果；`reset_conversation` 彻底清空。
- 系统提示词来自 `settings.ai_system_prompt`：只操作模拟计划、真实选课不可
  执行、信息不足先 `ask_user`、优先用工具。

## 关系

### 调用 / 引用

- `ai/providers.py` — `get_active_provider` 取启用上游与解密 Key
- `ai/crypto.py` — `CryptoError`（解密失败可读报错）
- `config.py` — 最大轮次、对话历史上限、系统提示词、分析迭代次数
- `models/schemas.py` — `CourseQuery`、`OptimizeRequest`、`PlanItem*Request`、`Plan`
- `plans/tools.py` — 查询/计划/指标/分析/优化/版本服务
- `plans/store.py` — 计划 CRUD、重命名/删除、版本、异常
- `plans/course_resolver.py` — `resolve_plan_item` 查询单课详情
- `httpx` — 上游流式请求

### 被导入

- `routers/ai.py` — SSE 聊天、answer、reset 端点与 `AskUserAnswer`
- `tests/test_ai_agent.py` — 脚本化假流驱动全部事件与状态机

## 关键词

### 事件

- `start` / `delta` / `tool_call` / `tool_result` / `ask_user` / `done` / `error`
- 事件为 `{"event": <name>, "data": {...}}`，由路由序列化为 SSE

### 异常

- `AgentError` — 可安全展示的 Agent 错误（含 status_code）
- `AgentConversationNotFound` — 会话不存在（404）
- `AgentConversationConflict` — pending 冲突/重复回答（409）
- `AgentUpstreamError` — 上游错误（502）

### 数据

- `AskUserAnswer` — `option_ids` / `text` / `discuss`
- `PendingQuestion` — 问题、选项、是否多选、上下文、followups
- `Conversation` — 消息、active_plan_id、pending、recent_tool_results
- `ToolContext` — client_id、会话、教务客户端 getter

### 函数

- `start_chat(client_id, conversation_id, message, jw_client_getter=...)` — 开始一轮
- `resume_chat(client_id, conversation_id, pending, answer, ...)` — 回答后恢复
- `prepare_chat` / `prepare_answer` / `reset_conversation` / `get_conversation`
- `tool_schemas()` — 对外工具定义
- `_run_loop` / `_run_followups` — 工具循环与同批后续调用
- `_stream_chat` / `_normalize_stream_chunk` / `_classify_http_error`
- `_trim_history` / `_serialize_tool_result` / `_clip_for_event`
- `_tool_*` — 各工具实现；`_execute_tool` — 统一异常转工具错误

## 任务 006 s4

- 仅原生 tools；注册表启动自检不含真实选课/抢课。
- 接通 s1 遗留：`plan_optimize` 的 `apply=true` 走 `tools.optimize_plan` 的
  版本化写入（`source="ai"`），计划可在版本历史回滚。
- 测试全部使用脚本化假流，不联网、不使用真实 Key。
