# frontend/src/components/AiSidebar.tsx

## 功能

全局 AI 选课助手右侧抽屉（任务 006 s5 新增），由 `Layout.tsx` 挂载，`open`/`onClose` 控制开合。

- 顶部显示当前启用上游的模型；显示 AI 当前计划（只读，可点击「查看计划」跳转 `/plans`），无计划时提示 AI 会自行创建/切换。
- 中部为对话时间线：用户/助手消息、流式增量文本、工具调用卡片（中文名称、参数摘要、结果摘要、执行状态），以及 askUser 问答卡片。
- askUser 卡片支持多选/单选（按 `allow_multiple`）、自由输入、「提交回答」与「聊聊这一点」；`discuss=true` 时把文字作为普通消息继续讨论。
- 未配置上游或未启用时显示提示与「前往设置」链接；输入与发送按钮相应禁用。
- 支持「清空会话」、错误提示与自动滚动到底部；不引入 UI 框架，沿用内联样式。

## 关系

### 调用 / 引用

- `hooks/useAi.ts` — `useAiChat()`（对话状态与 send/answer/reset）与 `useAiProviders()`（判断是否已启用上游）
- `hooks/usePlans.ts` — `usePlans()` 把 `activePlanId` 映射为计划名
- `api/client.ts` — `AiAskUserData`、`AskUserAnswer` 类型
- `react-router-dom` — `Link` 跳转 `/plans` 与 `/settings`

### 被导入

- `components/Layout.tsx` — 全局挂载

## 关键词

### 组件

- `AiSidebar` — 抽屉主体，props `{ open, onClose }`
- `AskUserCard` — 问答卡片（选项、自由输入、提交/讨论）
- `ToolCard` — 工具调用卡片

### 常量与工具

- `TOOL_LABELS` — 工具名到中文名映射
- `summarize()` — 截断参数/结果 JSON 摘要

## 被依赖

- `components/Layout.tsx` — 全局挂载 AI 侧边栏

## 审查收尾（s6）

- 增加轻量 Markdown 渲染（粗体、标题、列表、表格、代码块），不引入依赖。
- 「聊聊这一点」允许空文本（使用默认讨论语）；流式回复提供「停止」按钮。

## 任务 007 s3（基本要求入口）

- 顶部新增可折叠的「基本要求」区域，默认展开，挂载 `BasicRequirementsForm`；折叠状态仅本地维护，保存后不会自动收起，因此保存反馈保持可见。
- 基本要求与当前计划信息分开：表单用于编辑按客户端持久化的 `PlanSettings`，当前计划仍为只读展示。
- 展开的基本要求区域限制 `48vh` 高度并内部滚动，避免挤压下方对话区。
