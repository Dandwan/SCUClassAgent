# tests/test_ai_agent.py

## 功能

AI Agent 循环测试（任务 006 s4，对应提案 T6）。全部上游为脚本化假流，
不联网、不使用真实 API Key。

- 循环与事件：普通回复（start/delta/done）、多工具调用（参数分片累积）、
  工具轮次不设上限（任务 009 起 13 轮仍正常完成）、历史完整保留不截断。
- ask_user 状态机：暂停后发 ask_user 且无 done；answer 恢复；重复回答、
  并发回答均只有一个成功（409 语义）；`discuss=true` 关闭问题并追加讨论消息。
- 上游异常：无 active 上游、不支持原生 tools 均返回可读 error，序列化结果中
  不出现占位 Key。
- 工具注册表：名称不含 `select`/`grab`；正向断言必要工具存在；对外 schema
  不含内部 `_handler`；HTTP 错误分类文案安全。
- 优化写回：`plan_optimize` 的 `apply=true` 经版本化写入替换计划，最新版本
  `source="ai"`；`apply=false` 不写。
- 未登录：`search_courses` 返回「需要登录教务系统」工具错误。
- 评价工具（任务 010 s11）：`_FakeRatingsStore` + 构造档案驱动四个只读工具，
  断言数据未启用返回错误对象而非异常、教师分布、最近评价倒序、课程不返回
  `check_dist`、正文关键词检索与教师/课程过滤；注册表正向断言新工具，并断言
  `search_courses` 描述指向评价工具。
- SSE 路由：聊天事件流、pending 期间再发消息 409、answer 恢复后重复回答
  409、DELETE 重置会话、响应不含 Key。

## 关系

### 调用 / 引用

- `ai/agent.py` — `start_chat`/`resume_chat`/`prepare_answer`/工具注册表与内部函数
- `ai/providers.py`、`config.settings`、`plans/store.py`、`plans/tools.py`
- `routers/ai.py` + `fastapi.testclient.TestClient` — SSE 端点测试
- `unittest.mock.patch("ai.agent._stream_chat", new=...)` — 假流注入

### 被导入

<!-- 无已知消费者 -->

## 关键词

- `ScriptedStream` / `RaisingStream` — 按轮返回 chunk 或抛错的假流
- `_tool_round` / `_ask_round` / `_text_round` — chunk 构造辅助
- `AgentBase` / `TestAgentLoop` — 临时 AI 配置与 plan_store 夹具
- `TestRatingTools` — 评价工具假数据与只读行为
- `RATING_*` / `_make_rating_data` — 教师/课程/评价假档案
- `TestToolRegistry` — 白名单与错误分类
- `RouterBase` — SSE 端点测试夹具

## 任务 007 s2（基本要求注入）

- 新增 `test_basic_requirements_are_injected_into_system_prompt`：保存计划设置后
  驱动一轮假流，断言系统消息包含专业/校区/必选课程/希望与规避词条/额外注意
  事项，以及课表管理约定、硬/软判定说明与 force 提示。
- 新增 `test_settings_read_failure_falls_back_to_default_prompt`：mock
  `store.get_settings` 抛错，断言会话回退到 `settings.ai_system_prompt`，对话
  仍正常完成。

## 任务 009（移除轮次与历史上限）

- 删除对 `ai_agent_max_rounds` / `ai_conversation_history_limit` 的覆盖与恢复。
- `test_tool_rounds_are_not_capped`：连续 13 轮 `plan_list` 调用后仍发 `done`，
  上游共被调用 14 次，断言旧 12 轮上限已被移除。
- `test_history_is_preserved_without_truncation`：6 条既有消息完整保留，新增
  用户与助手消息后共 8 条，首条仍为最早的 user 消息。

## 任务 010 s11（评价工具）

- 新增 `TestRatingTools`：未启用返回 `{"error": "评价数据未导入或未启用"}`；
  教师搜索返回分布；教师档案最近评价按时间倒序；课程档案不返回考勤分布；
  正文检索命中与教师/课程过滤。
- 注册表测试新增四个评价工具与 `search_courses` 描述提示断言。
