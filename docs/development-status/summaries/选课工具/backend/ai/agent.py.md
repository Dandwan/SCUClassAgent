# ai/agent.py

## 功能

AI Agent 循环（任务 006 s4）。以 OpenAI 兼容协议调用当前启用上游的
`/chat/completions`，仅使用**原生 tools** 与流式响应，不降级为 JSON 模式。

- 上游调用：`_stream_chat` 用 `httpx.AsyncClient.stream` 读取 SSE，规范化
  `choices[0].delta` 的文本与 `tool_calls` 增量；401/403/404/429/超时/连接错误
  转为可读中文 `AgentError`，错误信息与日志不含 API Key。
- 工具注册表：硬编码白名单 `TOOL_SPECS` / `TOOL_NAMES`，只含课程检索/详情、
  教师评价库只读查询（任务 010 s11）、计划 CRUD/批量/替换/patch、计划查询/
  分析/指标/优化、版本列表/回滚与 `ask_user`；模块加载时自检名称不含
  `select`/`grab`。
- 工具实现：`_HANDLERS` 转调 `plans/tools.py`、`plans/store.py`、
  `plans/course_resolver.py`；写操作统一带 `source="ai"` 与中文 label。
  `search_courses` / 加课 / 替换 / 优化需要登录教务客户端，缺失时返回可读
  工具错误，计划类工具仍可用。
- 评价工具：`search_teacher_ratings` / `get_teacher_rating` /
  `get_course_ratings` / `search_reviews` 经 `ratings.store.get_store()` 惰性
  读取已启用数据（`asyncio.to_thread`），数据未导入/未启用统一返回
  `{"error": "评价数据未导入或未启用"}`，不抛异常；结果按条数与正文字符裁剪，
  课程档案不返回 `check_dist`（考勤只属于教师）。`search_courses` 描述提示
  模型另行调用评价工具，不自动附加评价摘要。
- 循环：`_run_loop` 累积流式 tool_calls、执行工具、把结果写回 tool 消息；
  不设最大轮次，按模型实际需要持续运行（任务 009 起）。
- 上下文控制：工具结果序列化超过 8000 字符时改为截断说明；会话历史完整
  保留、发送时不做条数截断（任务 009 起），由上游模型上下文窗口自然约束。
- `ask_user`：保存 `PendingQuestion`（含同批未执行的 followups），发
  `ask_user` 事件后暂停；`prepare_answer` 原子消费 pending（重复/并发回答抛
  409）；`resume_chat` 把答案作为 tool 结果写回并继续循环；`discuss=true`
  关闭问题、把用户文本转为普通 user 消息继续讨论。
- 会话：按 `(client_id, conversation_id)` 存内存，含消息、`active_plan_id`、
  pending 问题与最近工具结果；`reset_conversation` 彻底清空。
- 系统提示词：会话开始时按 `client_id` 读取 `store.get_settings`，由
  `ai/prompt.py` 构造包含基本要求、硬/软判定说明与课表管理约定的提示词，
  存入 `Conversation.system_prompt`；读取失败回退 `settings.ai_system_prompt`。
  原始提示词仍说明只操作模拟计划、真实选课不可执行、信息不足先 `ask_user`、
  优先用工具。

## 关系

### 调用 / 引用

- `ai/providers.py` — `get_active_provider` 取启用上游与解密 Key
- `ai/crypto.py` — `CryptoError`（解密失败可读报错）
- `config.py` — 系统提示词、分析迭代次数
- `models/schemas.py` — `CourseQuery`、`OptimizeRequest`、`PlanItem*Request`、`Plan`
- `plans/tools.py` — 查询/计划/指标/分析/优化/版本服务
- `plans/store.py` — 计划 CRUD、重命名/删除、版本、异常
- `plans/course_resolver.py` — `resolve_plan_item` 查询单课详情
- `ratings/store.py` — `get_store().get_data()` 读取已启用评价索引
- `ratings/matcher.py` — `match_course` 按课名/教师匹配课程档案
- `ratings/normalize.py` — `norm_course_name` / `normalize_name` 归一化查询词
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
- `Conversation` — 消息、active_plan_id、system_prompt、pending、recent_tool_results
- `ToolContext` — client_id、会话、教务客户端 getter

### 函数

- `start_chat(client_id, conversation_id, message, jw_client_getter=...)` — 开始一轮
- `resume_chat(client_id, conversation_id, pending, answer, ...)` — 回答后恢复
- `prepare_chat` / `prepare_answer` / `reset_conversation` / `get_conversation`
- `tool_schemas()` — 对外工具定义
- `_run_loop` / `_run_followups` — 工具循环与同批后续调用
- `_stream_chat` / `_normalize_stream_chunk` / `_classify_http_error`
- `_resolve_system_prompt(client_id)` — 读取计划设置并构造提示词，失败回退默认
- `_build_payload` — 使用 `Conversation.system_prompt`，空时回退配置默认
- `_serialize_tool_result` / `_clip_for_event`
- `_tool_*` — 各工具实现；`_execute_tool` — 统一异常转工具错误
- `_current_ratings_data` / `_find_teacher_profile` / `_find_course_profile`
- `_rating_teacher_brief` / `_rating_course_brief` / `_rating_evaluation_brief`
- `_rating_profile_evaluations` / `_rating_recent_evaluations` / `_clamp_int`

## 任务 006 s4

- 仅原生 tools；注册表启动自检不含真实选课/抢课。
- 接通 s1 遗留：`plan_optimize` 的 `apply=true` 走 `tools.optimize_plan` 的
  版本化写入（`source="ai"`），计划可在版本历史回滚。
- 测试全部使用脚本化假流，不联网、不使用真实 Key。

## 任务 007 s2（基本要求注入）

- `start_chat` 在会话开始时读取计划设置，把基本要求渲染进系统提示词并保存到
  `Conversation.system_prompt`；后续轮次复用同一提示词。
- 提示词固定声明「仅余量与时间冲突是硬事实，工具提示不一定准确，可自行判断
  是否 force 并说明理由」，并包含候选/临时展示课表使用约定。
- 设置读取异常只记录 warning 并回退原提示词，不阻塞对话。

## 任务 009（移除轮次与历史上限）

- 删除 `settings.ai_agent_max_rounds` 的轮次计数与超限 `error` 分支，工具循环
  按模型需要持续运行。
- `_build_payload` 直接发送完整 `conversation.messages`，删除 `_trim_history`；
  `_finish_turn` 只更新 `updated_at`。
- 工具结果裁剪、事件裁剪、检索条数、最近工具结果与上游超时保持不变。

## 任务 010 s11（评价工具）

- 新增四个只读工具与 handler：`search_teacher_ratings`（姓名/学院关键词，
  返回均分、评价数、点名/给分/考核分布）、`get_teacher_rating`（姓名 +
  可选学院，返回档案与最近 10 条评价）、`get_course_ratings`（课名 + 可选
  教师，返回均分、教师列表与最近评价，不含 `check_dist`）、`search_reviews`
  （正文关键词检索，可按教师/课程过滤，默认 20 条）。
- 常量：`MAX_RATING_RESULTS=20`、`MAX_RATING_DETAIL_EVALS=10`、
  `MAX_REVIEW_CHARS=300`；查询结果仍受 `MAX_TOOL_RESULT_CHARS` 兜底裁剪。
- 数据未启用时返回可读错误对象；`search_courses` 描述增加「需要评分/点名时
  调用评价工具」提示，不自动附加评价。注册表自检与 `select`/`grab` 断言保持。
- 测试：新增 `TestRatingTools` 覆盖未启用错误、分布、最近评价排序、课程不返回
  考勤分布、正文检索与过滤；注册表正向断言新工具。
