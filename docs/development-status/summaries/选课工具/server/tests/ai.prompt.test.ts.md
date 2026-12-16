# 选课工具/server/tests/ai.prompt.test.ts

## 功能

系统提示词构造测试（任务 012 s7，任务 011 s2 更新课表约定断言），移植 `backend/tests/test_ai_prompt.py` 全部用例并补充数字格式断言：

- 内容：三类课表约定（恒定只读、恒定课程不可编辑、临时/候选语义）、`plan_set_kind`/`plan_cleanup_temporary`、硬/软资格判定、评价库枚举与无阈值、偏好声明与固定分隔标记、基本要求逐项渲染、`renderBasicRequirements` 块结构。
- 限制与防护：词条截断去重、列表顺序稳定、总长度不超过 `MAX_PROMPT_CHARS`、自定义小上限仍保留分隔标记、用户文本无法伪造块边界、原始系统提示词位于偏好块之前。
- `formatGeneralNumber` 对齐 Python `:g` 的常见值。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/prompt.ts` — 被测模块。
- `选课工具/server/src/models/schemas.ts` — `planSettingsSchema` 构造默认设置。
- `vitest`。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- 注入防护断言 / 分隔标记唯一 / 长度上限 / 恒定只读约定

## 被依赖

<!-- 无已知消费者 -->

