# 选课工具/server/src/ai/agent.ts

## 功能

AI Agent 循环（任务 012 s9，任务 011 s2 扩充恒定只读边界），逐段移植原 Python `ai/agent.py`，事件协议与工具能力一致：

- 上游调用：以 OpenAI 兼容 `/chat/completions` 流式请求当前启用上游，**仅原生 tools**、不降级 JSON 模式；解析增量文本与 `tool_calls`，累积跨片参数；401/403/404/429/超时/连接失败映射为可读中文 `AgentUpstreamError`，未配置/未启用/无 Key 均为明确 `AgentError`，错误与日志不含 API Key。
- 工具白名单：硬编码 `TOOL_SPECS`/`TOOL_NAMES`，覆盖课程检索与详情（`search_courses` 任务 013 起支持 `slots` 参数，描述明确「课程所有上课时间都必须落在这些格子内（完全落在，不能超出）」）、教师评价库四个只读查询、计划列表/创建/复制/重命名/删除/批量加删/替换/patch/读取/分析/指标/优化/版本列表/回滚/`plan_set_kind`/`plan_cleanup_temporary`、`ask_user`；模块加载时自检名称不含 `select`/`grab`，handler 注册表与工具名一一对应。
- 恒定只读：所有计划写工具接入 `PlanTools` 守卫；`plan_rename`/`plan_delete` 在 handler 先 `getPlan` 并拒绝 `kind="constant"`；`plan_set_kind` 只接受 temporary/candidate，`constant` 或非法值返回可读错误；`plan_cleanup_temporary` 只删临时方案并在活动方案被删时清空 `active_plan_id`。`ConstantReadOnlyError` 统一映射为 `{error}`。
- 新建计划：`plan_create` 以 `{kind:"temporary"}` 调用服务层；计划工具结果包含 `kind`，课程项结果包含 `constant`。
- 循环语义：不设工具轮次与历史条数上限；每轮将 assistant（含 `tool_calls`）写回历史，逐个执行工具写回 `tool` 消息；工具结果超过 `MAX_TOOL_RESULT_CHARS`（8000）时改为 `{truncated, content}`；事件回显裁剪到 `MAX_EVENT_RESULT_CHARS`（4000），会话仅保留最近 10 条工具结果。
- `ask_user`：保存 pending 问题与同批后续 tool_calls，发出 `ask_user` 事件并结束本次流；`prepareAnswer` 无 `await` 地原子消费 pending，重复/并发回答抛 `AgentConversationConflict`（409），不存在抛 404；`discuss=true` 关闭问题并转为普通用户消息继续；回答作为 `tool` 消息写回并先补齐 followups，保持 assistant→tool 配对。
- 会话：按 `(client_id, conversation_id)` 存内存 `Conversation`（消息、`active_plan_id`、`system_prompt`、pending、最近工具结果、时间戳）；`resetConversation` 彻底清空；`prepareChat` 在 pending 时抛 409。
- 系统提示词：`startChat` 按 client 读取 `PlanSettings` 调 `buildSystemPrompt`；读取失败回退配置默认提示词，不阻塞对话。
- 依赖（provider 配置、计划/评价库存储、解析器、流式函数）通过 `AgentRuntimeDeps` 注入，测试用脚本化假流与临时目录，不联网、不使用真实 Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — `aiSystemPrompt`、`planAnalysisIterations`。
- `选课工具/server/src/ai/providers.ts` — `getActiveProvider`、`ActiveProvider`、`ProviderStoreOptions`。
- `选课工具/server/src/ai/crypto.ts` — `CryptoError`（解密失败映射）。
- `选课工具/server/src/ai/prompt.ts` — 系统提示词构造。
- `选课工具/server/src/plans/tools.ts` — `PlanTools` 与 `LoginRequiredError`/`CourseResolutionError`/`IneligibleItemError`/`ConstantReadOnlyError`。
- `选课工具/server/src/plans/store.ts` — `PlanStore`、`getStore` 与计划错误类型。
- `选课工具/server/src/plans/courseResolver.ts` — 默认 `resolvePlanItem`。
- `选课工具/server/src/ratings/store.ts`、`loader.ts`、`matcher.ts`、`normalize.ts` — 评价数据、索引与匹配。
- `选课工具/server/src/models/schemas.ts` — `CourseQuery`、`PlanItemAddRequest`、`PlanItemReplaceRequest`、`OptimizeRequest` 等 zod 契约。
- `选课工具/server/src/lib/sse.ts` / `lib/errors.ts` — 上游 SSE 解析与错误消息。

### 被依赖

- `选课工具/server/src/routers/ai.ts` — `startChat`/`resumeChat`/`prepareChat`/`prepareAnswer`/`resetConversation` 与错误类型。
- `选课工具/server/tests/ai.agent.test.ts` — 循环、ask_user、评价工具、注册表、恒定只读边界与错误分类用例。
- `选课工具/server/tests/routers.ai.test.ts` — 假流与内存储注入。

## 关键词

### 导出

- 常量：`MAX_TOOL_RESULT_CHARS`、`MAX_SEARCH_RESULTS`、`MAX_RATING_RESULTS`、`MAX_RATING_DETAIL_EVALS`、`MAX_REVIEW_CHARS`、`MAX_EVENT_RESULT_CHARS`、`MAX_RECENT_TOOL_RESULTS`、`REQUEST_TIMEOUT`、`CONNECT_TIMEOUT`、`TOOL_SPECS`、`TOOL_NAMES`
- 异常：`AgentError`、`AgentConversationNotFound`、`AgentConversationConflict`、`AgentUpstreamError`
- 会话：`Conversation`、`getConversation`、`resetConversation`、`clearAllConversations`、`prepareChat`、`prepareAnswer`、`PendingQuestion`、`AskUserAnswer`、`askUserAnswerSchema`
- Agent：`startChat`、`resumeChat`、`executeTool`、`toolSchemas`、`ToolContext`
- 流式：`defaultStreamChat`、`normalizeStreamChunk`、`classifyHttpError`、`StreamChatFn`、`ChatPayload`、`NormalizedChunk`
- 依赖注入：`AgentRuntimeDeps`、`AgentPlanStoreLike`、`RatingsStoreLike`、`JwClientGetter`

### 规则

- 仅原生 tools / 无 select-grab / 无轮次与历史上限 / ask_user 原子消费 409 / 工具结果 8000 与事件 4000 裁剪 / 错误与日志不含 Key / AI 恒定只读 / 工具结果带 kind 与 constant

## 被依赖

<!-- 无已知消费者 -->

