# 009 — 移除 AI Agent 轮次与历史上限

## §1 概述

AI 选课 agent 原先受 `ai_agent_max_rounds`（默认 12 轮）与 `ai_conversation_history_limit`（默认 40 条）两个人为上限约束。本任务移除这两个上限：工具循环按模型实际需要持续运行，会话历史完整保留，改由上游模型自身的上下文窗口自然约束；工具结果裁剪、请求超时等安全兜底保持不变。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 移除历史上限后，长对话会把完整消息链发送给上游，可能触发上游的 context length 错误。这是用户明确要求的取舍，不在本任务内引入自动压缩或摘要机制。
- ⚠️ 工具结果裁剪（8000/4000/30/10 等常量）与上游超时不是「轮次/历史上限」，必须保留，不要一并删除。

## §2 触发停下报告的红线

- 若实现中需要引入上下文压缩、滚动摘要或新的存储机制，立即停下报告——这超出移除上限的范围。
- 若移除上限导致既有 SSE 状态机、ask_user 恢复流程或工具白名单语义发生变化，停下核对。
- 若测试需要改为依赖真实上游或网络，停下报告。
- 允许声明遗留：超过上游上下文窗口时由上游返回错误，不做本地兜底。

## §3 文件变更指导

- `选课工具/backend/config.py`（P0）：删除 `ai_agent_max_rounds` 与 `ai_conversation_history_limit` 两个配置字段，保留 `plan_version_limit`、`ai_system_prompt` 等。
- `选课工具/backend/ai/agent.py`（P0）：`_run_loop` 去掉轮次计数与超限 error 分支；`_build_payload` 直接使用完整 `conversation.messages`；删除 `_trim_history`；`_finish_turn` 只更新时间戳；同步模块 docstring。
- `选课工具/backend/tests/test_ai_agent.py`（P0）：移除对已删配置的引用；将「最大轮次报错」改为「超过旧上限仍正常完成」；将「历史截断」改为「历史完整保留」。
- 摘要与稳定知识（P1）：更新 `ai/agent.py`、`config.py` 摘要，以及架构、模块设计、规范中关于轮次/历史截断的表述。

### 将修改的文件

- `选课工具/backend/config.py`
- `选课工具/backend/ai/agent.py`
- `选课工具/backend/tests/test_ai_agent.py`
- `docs/development-status/summaries/选课工具/backend/ai/agent.py.md`
- `docs/development-status/summaries/选课工具/backend/config.py.md`
- `docs/development-status/knowledge/架构.md`
- `docs/development-status/knowledge/模块设计.md`
- `docs/development-status/knowledge/规范.md`

### 将创建的文件

- `docs/development-status/tasks/009-小修改/report.md`

### 将删除的文件

- 无。

## §4 约束与注意事项

- 工具白名单、ask_user 状态机、SSE 事件、错误分类与 Key 脱敏均不变。
- 删除两个配置项属于内部配置契约变更，不涉及对外 HTTP API；环境变量 `AI_AGENT_MAX_ROUNDS` / `AI_CONVERSATION_HISTORY_LIMIT` 不再生效。
- 保留 `MAX_TOOL_RESULT_CHARS`、`MAX_EVENT_RESULT_CHARS`、`MAX_SEARCH_RESULTS`、`MAX_RECENT_TOOL_RESULTS` 与请求超时。
- 不新增依赖，不改变调用上游的协议与流式解析。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `backend/config.py` | 258 | -7 | 251 |
| `backend/ai/agent.py` | 1393 | -22 | 1371 |
| `backend/tests/test_ai_agent.py` | 约 470 | +2 | 约 472 |

合计：净减少约 27 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 循环无固定轮次上限，但每轮仍完整执行工具并把结果写回；模型返回纯文本时正常 `done`。
- 历史消息在会话内完整保留，发送 payload 时不做条数截断。
- 工具结果单条裁剪仍生效，避免单次超大结果直接撑爆上下文。
- 所有既有测试通过；新增测试证明 13 轮工具调用不被中断、长历史不被截断。

## §7 疑问

所有疑问已在方案打磨阶段通过与用户反复确认解决，无遗留模糊点。

## §8 测试流程

- 在 `选课工具/backend` 下运行 `conda run -n scu_class python -m unittest tests.test_ai_agent -v`，确认 23 项通过。
- 运行 `conda run -n scu_class python -m unittest discover -s tests`，确认全量 236 项通过。
- 用 `grep` 确认代码与测试中不再引用 `ai_agent_max_rounds` / `ai_conversation_history_limit` / `_trim_history`。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| 测试 | agent 与全量测试均 OK | 修复后重跑 |
| 文档 | 摘要、稳定知识、报告已同步 | 补齐后再提交门禁 |

## §9 提交约束

代码变更、摘要更新、被依赖关系修复、交接记录必须捆绑在同一提交内。

## §10 实施者打勾 checklist

- [ ] §3 删除两个配置字段
- [ ] §3 移除轮次计数与历史截断
- [ ] §3 调整测试并覆盖新行为
- [ ] §8 全量测试通过
- [ ] 摘要与稳定知识同步
