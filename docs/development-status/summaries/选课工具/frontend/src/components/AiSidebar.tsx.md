# frontend/src/components/AiSidebar.tsx

## 功能

全局 AI 选课侧栏（任务 006 s5 新增，任务 010 s1 重做视觉与布局）。由 `Layout.tsx` 挂载，`open`/`onClose` 控制开合。

- 桌面端不再 fixed 覆盖：作为 `.app-shell` 的 flex 列参与布局并挤压页面内容；≤900px 由 CSS 改为覆盖式抽屉。
- 头部显示当前启用上游模型（未配置时提示），提供「清空」会话与关闭按钮。
- 可折叠「基本要求」区域（`BasicRequirementsForm`）；发送按钮为「填写基本信息」时展开该区域并高亮，但不改变原有手动折叠开关。
- 当前计划只读展示，可跳转 `/plans`。
- 对话时间线：用户/助手消息、轻量 Markdown、流式增量、工具卡（名称/参数/结果/状态）、askUser 卡片（多选/单选、自由输入、提交回答、聊聊这一点）、错误提示与停止流式。
- 发送按钮按真实状态切换：
  - 无启用上游 →「设置 API」，点击跳转 `/settings?tab=ai`；
  - 基本要求未填写（`PlanSettings.my_major/my_grade/campus` 任一为空）→「填写基本信息」；
  - 两者就绪 →「发送」。
- 不配置上游时输入框禁用并提示前往设置。

## 关系

### 调用 / 引用

- `hooks/useAi.ts` — `useAiChat()` 对话状态与 send/answer/reset/stop；`useAiProviders()` 判断启用上游
- `hooks/usePlans.ts` — `usePlans()` 映射计划名；`usePlanSettings()` 判断基本要求是否填写
- `api/client.ts` — `AiAskUserData`、`AskUserAnswer` 类型
- `components/BasicRequirementsForm.tsx` — 基本要求表单
- `react-router-dom` — `Link` 跳转 `/plans`，`useNavigate` 跳转设置页

### 被导入

- `components/Layout.tsx` — 全局挂载

## 关键词

### 组件

- `AiSidebar` — 侧栏主体，props `{ open, onClose }`
- `AskUserCard` — 问答卡片
- `ToolCard` — 工具调用卡片

### 常量与工具

- `TOOL_LABELS` — 工具名到中文名映射
- `summarize()` — 截断参数/结果 JSON 摘要
- `renderMarkdown()` / `renderInline()` — 轻量 Markdown 渲染
- `SendMode` — `'api' | 'info' | 'send'` 发送按钮状态

## 被依赖

- `components/Layout.tsx` — 全局挂载 AI 侧栏
