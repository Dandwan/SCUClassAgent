# 选课工具/server/src/ai/prompt.ts

## 功能

系统提示词纯函数构造（任务 012 s7），逐段移植原 Python `ai/prompt.py`，输出语义与旧版一致：

- 常量：`MAX_PROMPT_CHARS`（6000）、`MAX_ITEM_CHARS`（60）、`MAX_LIST_ITEMS`（20）、`MAX_NOTE_CHARS`（1200）、固定分隔标记 `USER_PREFERENCES_BEGIN`/`USER_PREFERENCES_END`。
- `renderBasicRequirements(settings)`：把专业、年级、校区、预期学分（对齐 Python `:g`）、预计课程量、必选课程、希望/规避类型、感兴趣/不感兴趣方向与额外注意事项渲染为带偏好声明与固定分隔标记的块；无内容时返回「用户尚未填写具体基本要求」。
- `buildSystemPrompt(settings, basePrompt?, maxChars?)`：固定拼接原系统提示词、硬事实与工具提示、评价库说明、模拟课表使用约定，再拼接偏好块；超长时优先截断用户偏好正文（保留系统规则、约定与分隔标记），极端上限下先压缩规则前缀；最终结果按 `maxChars` 截断。
- 注入防护：用户文本中的固定分隔标记被替换为「［已移除分隔标记］」；词条逐条截断、去空、去重保序并限制条数；额外注意事项按行保留并限长。
- `formatGeneralNumber`：模拟 Python `f"{value:g}"`（6 位有效数字、按需科学计数法），供预期学分渲染与单测使用。

## 关系

### 调用 / 引用

- `选课工具/server/src/models/schemas.ts` — `PlanSettings` 类型（zod 推导，字段带默认值）。

### 被依赖

- 后续 `ai/agent.ts`（s9）— 会话开始时按 client 读取计划设置并构造系统提示词。
- `选课工具/server/tests/ai.prompt.test.ts` — 内容、长度上限、截断与注入防护用例。

## 关键词

### 导出

- 常量：`MAX_PROMPT_CHARS`、`MAX_ITEM_CHARS`、`MAX_LIST_ITEMS`、`MAX_NOTE_CHARS`、`USER_PREFERENCES_BEGIN`、`USER_PREFERENCES_END`
- 函数：`buildSystemPrompt`、`renderBasicRequirements`、`formatGeneralNumber`

### 安全

- 固定分隔标记 / 用户文本仅作偏好声明 / 标记清理防伪造块边界 / 逐条截断与总长度上限
