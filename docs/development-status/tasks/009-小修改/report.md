# 009 实现报告 — 移除 AI Agent 轮次与历史上限

## 变更

- `选课工具/backend/config.py`：删除 `ai_agent_max_rounds` 与 `ai_conversation_history_limit` 两个配置字段；保留 `plan_version_limit`、`ai_system_prompt` 等其余 AI 配置。
- `选课工具/backend/ai/agent.py`：
  - `_run_loop` 删除轮次计数与「已达到最大工具轮次」的 `error` 分支，循环按模型实际需要持续运行。
  - `_build_payload` 直接发送完整 `conversation.messages`，不再调用 `_trim_history`。
  - 删除 `_trim_history`；`_finish_turn` 只更新 `updated_at`。
  - 同步模块 docstring。
- `选课工具/backend/tests/test_ai_agent.py`：
  - 移除对已删除配置的引用。
  - `test_tool_rounds_are_not_capped`：连续 13 轮工具调用（旧上限为 12）仍正常 `done`。
  - `test_history_is_preserved_without_truncation`：6 条既有历史完整保留，新增消息后共 8 条。
  - 更新测试模块覆盖说明。

## 保留项

工具结果单条裁剪（8000 字符）、事件回显裁剪（4000 字符）、检索条数（30）、最近工具结果（10）、上游请求超时（60s/10s）、工具白名单与 ask_user 状态机均未改动。

## 验证

- `conda run -n scu_class python -m unittest tests.test_ai_agent -v`：23 项全部通过。
- `conda run -n scu_class python -m unittest discover -s tests`：236 项全部通过。
- `grep` 确认源码与测试中不再引用 `ai_agent_max_rounds`、`ai_conversation_history_limit`、`_trim_history`。

## 遗留与取舍

- 历史不再本地截断，长对话可能超过上游模型的上下文窗口；此时由上游返回错误，本任务不引入自动压缩或滚动摘要。
- 环境变量 `AI_AGENT_MAX_ROUNDS`、`AI_CONVERSATION_HISTORY_LIMIT` 不再生效。
