# frontend/src/hooks/useAi.ts

## 功能

AI 上游设置与对话 Hook（任务 006 s5 新增）。

上游部分封装 React Query：`useAiProviders` 查询当前客户端全部上游（后端只返回 `has_api_key`），并提供新增/更新/删除/启用/测试连接 mutation；写操作成功后统一失效 `['aiProviders']`。API Key 只随 mutation 变量提交给后端，不写入前端 state 持久层。

对话部分用 `useReducer` 维护 SSE 流状态机：把 `start`/`delta`/`tool_call`/`tool_result`/`ask_user`/`done`/`error` 事件折叠到同一条时间线（消息与工具卡按发生顺序排列）。`send()` 发起 `POST /api/ai/chat`，`answer()` 提交 askUser 回答并恢复流，`reset()` 清空服务端会话与本地状态，`stop()` 可中断当前流。工具结果涉及 `plan_*` 时自动失效 `plans`/`plan`/`planAnalysis`/`planVersions`，让 AI 改计划后 UI 立即刷新；`activePlanId` 从 `start` 事件与计划工具结果的 `plan_id` 同步。

## 关系

### 调用 / 引用

- `api/client.ts` — `fetchAiProviders`、`createAiProvider`、`updateAiProvider`、`deleteAiProvider`、`activateAiProvider`、`testAiProvider`、`streamAiChat`、`answerAiQuestion`、`resetAiConversation` 及事件类型
- `@tanstack/react-query` — `useQuery`、`useMutation`、`useQueryClient`

### 被导入

- `components/AiSidebar.tsx` — 使用 `useAiChat()` 与 `useAiProviders()`
- `pages/SettingsPage.tsx` — 使用上游查询与全部上游 mutation

## 关键词

### 上游 Hook

- `useAiProviders()` — 上游列表（queryKey `['aiProviders']`）
- `useCreateAiProvider()` / `useUpdateAiProvider()` / `useDeleteAiProvider()` / `useActivateAiProvider()`
- `useTestAiProvider()` — 最小 chat/tools 探测，返回 `AiProviderTestResult`

### 对话 Hook

- `useAiChat()` — 返回 `{ state, send, answer, reset, stop }`
- `AiChatState` — `conversationId`/`provider`/`model`/`activePlanId`/`timeline`/`streamId`/`pending`/`streaming`/`error`
- `AiTimelineItem` — `{ kind: 'message' }` 或 `{ kind: 'tool' }` 的时间线项
- `appendDelta()` / `handleEvent()` / `extractPlanId()` — 事件折叠与计划 ID 提取

### 内部函数

- `unwrap<T>()` — 解包 `{success, data, error}`
- `useInvalidateProviders()` — 失效上游列表

## 被依赖

<!-- 无已知消费者 -->

