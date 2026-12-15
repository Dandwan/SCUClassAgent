# 006 — AI 选课工具与对话

## §1 概述

在任务 005 的模拟课表基础上，一次任务、分阶段完成 AI 选课的全部目标：

1. **通用工具层**：课程约束查询、只读预览、批量计划操作、派生时段指标、通用约束优化器——不针对任何单一场景写专用接口。
2. **计划版本历史**：所有计划变更自动快照，保留最近 50 版，可查看与回滚。
3. **AI 上游设置**：新增设置页面，管理多个 OpenAI 兼容上游（名称、base_url、模型、API Key），可启用其一；API Key 用本机主密钥加密落盘。
4. **后端 Agent 循环**：仅使用原生 tool calling，流式 SSE；工具调用可暂停等待用户选择，再恢复。
5. **`askUser` 交互工具**：模型向用户提问，前端渲染选项；用户可点选、自由输入，或点「聊聊这一点」转为讨论。
6. **全局 AI 侧边栏**：所有页面可唤起；AI 自选计划，不需要用户指定；展示对话、工具调用、askUser 卡片与当前计划。
7. **端到端验收**：用 DeepSeek 真实模型（Key 仅经环境变量 `DEEPSEEK_API_KEY` 提供）验证「晚上没课 / 最少早八 / 最有趣代理 / 强选不可选 / 版本回滚」等测试场景。

**硬边界**：AI 永远不能执行真实选课/退课/抢课；工具白名单中不存在任何真实选课端点。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **密钥安全**：API Key 只能加密落盘，GET 永不返回明文，日志/错误/提交历史/摘要都不得出现 Key；测试用 Key 只从环境变量读取。用户已提供一个 DeepSeek Key，测试后应立即作废重发。
- ⚠️ **真实选课隔离**：工具注册表只包含检索、模拟计划、分析/优化、版本、askUser；禁止出现 `select`、`select-batch`、`grab/*`。必须有测试断言注册表不含这些能力。
- ⚠️ **askUser 状态机**：工具调用中途暂停、等待用户回答、再恢复是易错点；必须持久化会话状态与 pending 问题，避免并发/重复恢复。
- ⚠️ **仅原生 tools**：所选上游必须支持 tool calling；不支持时明确报错，不静默降级为 JSON 模式。
- ⚠️ **版本历史增长**：每计划最多 50 版，超限裁剪；快照必须与变更同事务，避免半写状态。
- ⚠️ **AI 自动改计划**：AI 可直接增删改模拟计划；必须通过版本历史可回滚，且 UI 实时可见。
- ⚠️ **不要为测试场景写专用接口**：「晚上没课」「最少早八」「最有趣」是验收场景，不是产品功能；只能通过通用查询/约束/指标/优化器组合达成。

## §2 触发停下报告的红线

- 任何需要新增或调用真实选课/抢课端点、或把 `select`/`grab` 暴露给模型的改动 → 停下报告。
- 需要把 API Key 明文落盘、写入日志、返回给前端、写进文档或提交历史 → 停下报告。
- 为实现某个测试场景而新增专用端点/硬编码「晚上没课」等逻辑 → 停下报告，改用通用工具组合。
- 上游不支持原生 tools 时要求静默降级或自行实现伪协议 → 停下报告；按 §4 明确报错。
- 版本快照无法与计划变更保持原子性，或会导致数据丢失 → 停下报告。
- 实际源码改动偏离 §5 估计 ≥30% 且无法解释 → 逐文件核对并停下报告。
- 真实模型测试需要 Key 而环境变量缺失 → 该项声明为遗留，不得把 Key 写进代码或文档。

## §3 文件变更指导

按 P0 → P1 → P2 顺序实施。

### P0 · 通用工具层（S1）

**修改 `backend/models/schemas.py`**（只追加）：

- 课程查询：`CourseQuery`（`keyword`、`mode`、`campus`、`department`、`course_category`、`teacher`、`weekdays: List[int]`、`period_from`、`period_to`、`min_credit`、`max_credit`、`only_available`、`limit`、`offset`）。
- 派生指标：`DayMetrics`（`weekday`、`occupied_periods`、`early_count`、`late_count`、`earliest_period`、`latest_period`、`evening_free`、`free_day`）与 `PlanMetrics`（`days`、`evening_free_weekdays`、`free_weekdays`、`total_early`、`total_late`、`total_credit`）。
- 预览：`PlanPreviewRequest`（`course_code`、`seq_code`）与 `PlanPreviewResult`（`selectable`、`reasons`、`conflicts`、`would_add`、`plan_metrics_after`）。
- 批量：`PlanItemsBatchRequest`（`items: List[PlanItemAddRequest]`、`replace: bool=false`）。
- 优化：`OptimizeConstraints`（`forbidden_periods: Dict[int, List[int]]`、`max_early`、`max_late`、`min_credit`、`max_credit`、`preferred_categories`、`preferred_keywords`、`weights`）与 `OptimizeRequest`（`candidate_limit`、`constraints`、`apply: bool=false`）。

**新建 `backend/plans/metrics.py`**：从 `PlanItem` 列表计算 `PlanMetrics`；按周次过滤可用；`evening_free` 指该天 9-12 节无课，`free_day` 指该天无课；早课为 1-2 节，晚课为 9-12 节。

**新建 `backend/plans/optimizer.py`**：确定性通用优化器：

- 输入候选 `PlanItem` 列表 + `OptimizeConstraints`；以周次/节次冲突为硬约束，`forbidden_periods`、`max_early`、`max_late`、`min/max_credit` 为硬约束；`preferred_categories`/`preferred_keywords`/热度代理按权重打分。
- 贪心 + 回溯剪枝（候选上限内）；结果确定、可复现；不保证全局最优，必须在输出说明。
- 返回候选组合与指标；`apply=true` 时用版本化写入替换计划课程。
- 不硬编码任何「晚上没课/最少早八」场景；由调用方传约束。

**新建 `backend/plans/tools.py`**：工具实现（纯函数/服务层，不依赖 FastAPI）：

- `search_courses(client, query)`：复用 `fetch_available_courses` + `_apply_local_filters` 思路，支持上述过滤；返回紧凑摘要（课程号/课序号/名称/教师/学分/时间/余量/类别/限制）。
- `preview_add(plan, item, settings, ...)`：只读评估，不写。
- `add_items/remove_items/replace_item/patch_item`：批量/单条，内部走 store（带版本快照）。
- `get_plan/analyze_plan/list_plans/create_plan/duplicate_plan`。
- `optimize_plan`。
- `list_versions/restore_version`。
- 供 S4 的 Agent 工具注册表复用；不直接暴露 HTTP。

**修改 `backend/routers/plans.py`**：追加只读预览、批量加删/替换、派生指标、通用优化、版本列表/回滚端点。所有返回 Plan 的端点继续保证资格一致性。

### P0 · 计划版本历史（S2）

**修改 `backend/plans/store.py`**：

- 状态中为每个计划保存 `history: List[PlanVersion]`；每次计划变更（create/rename/add/remove/patch/replace/restore、AI 与手动均算）在写入前/后记录快照（建议记录变更后的状态 + 来源标签 `manual`/`ai`），保留最近 50 版。
- 新增 `PlanVersion` 模型：`version_id`、`created_at`、`source`、`label`、`plan`（完整快照）。
- 新增 `list_versions(client_id, plan_id)`、`restore_version(client_id, plan_id, version_id)`；恢复本身也产生一条新版本，避免历史断裂。
- 快照与变更在同一 `asyncio.Lock` 内完成，先写快照再写计划或原子合并，禁止半写。
- 对外返回的计划详情不包含完整 history，避免响应膨胀；仅摘要。

**修改 `backend/models/schemas.py`**：追加 `PlanVersionSummary`、`PlanVersionDetail`；计划详情仍不含 history。

### P0 · AI 上游设置与加密（S3）

**修改 `backend/config.py`**：追加 AI 配置目录（默认 `~/.config/scu-course-tool/`）、主密钥文件路径（`ai_master.key`）、上游存储文件（`ai_providers.json`）、版本历史上限（50）、Agent 最大工具轮次（如 12）、对话历史条数上限（如 40）、默认系统提示词。全部可环境变量覆盖。

**修改 `backend/requirements.txt`**：增加 `cryptography`（Fernet）。

**新建 `backend/ai/__init__.py`、`backend/ai/crypto.py`**：

- 首次使用自动生成本机主密钥文件（`0600`，目录 `0700`），用 Fernet 加密/解密。
- 提供 `encrypt_secret` / `decrypt_secret`；密钥缺失时生成；文件权限异常或解密失败时返回明确错误，不静默。
- 模块级 logger 不打印明文。

**新建 `backend/ai/providers.py`**：

- 上游存储按 `client_id` 隔离，JSON 落盘（项目外）；每项：`id`、`name`、`base_url`、`model`、`api_key_ciphertext`、`enabled`、`created_at`。
- 同一 client 只有一个 `active` 上游；CRUD + `activate`；对外模型 `AiProviderPublic` 只含 `has_api_key: bool`，永不返回密文/明文。
- 提供 `get_active_provider(client_id)` 供 Agent 使用。
- 写入用原子替换 + 每 client 锁。

**新建 `backend/routers/ai.py`**：

- `GET/POST /api/ai/providers`、`PATCH/DELETE /api/ai/providers/{id}`、`POST /api/ai/providers/{id}/activate`。
- `POST /api/ai/providers/test`：用给定配置做一次最小 chat/tools 探测，返回是否支持原生 tools；不记录 Key。
- 响应沿用 `{success, data, error}`；DELETE 删除后若为 active，允许无 active。

### P0 · 后端 Agent 循环与 askUser（S4）

**新建 `backend/ai/agent.py`**：

- OpenAI 兼容客户端（httpx），流式 `chat/completions`，仅原生 `tools`；请求体 `tools` 来自注册表。
- 工具注册表：`search_courses`、`get_course_detail`、`plan_list/create/duplicate/rename/delete`、`plan_add_items/remove_items/replace_item/patch_item`、`plan_get/analyze/metrics`、`plan_optimize`、`plan_list_versions/restore_version`、`ask_user`。**禁止**注册真实选课/抢课。
- 工具结果裁剪为紧凑 JSON（限制条数/字段），避免上下文膨胀；对话历史按配置条数截断。
- 工具循环最多 N 轮；超过则返回明确错误。
- **askUser**：模型调用 `ask_user` 时，后端保存会话 + pending tool_call，向前端发 `ask_user` SSE 事件并结束本次流；`POST /api/ai/conversations/{id}/answer` 接收 `{option_ids?, text?, discuss?}`，若 `discuss=true` 则把用户自由文本作为消息继续，问题视为已关闭；否则把答案作为 tool 结果恢复循环并继续流式输出。
- 会话状态按 `(client_id, conversation_id)` 存内存：消息、active plan id、pending 问题、最近工具结果；提供 `DELETE` 重置。
- 系统提示词明确：只操作模拟计划、真实选课不可执行、缺信息用 ask_user 询问、优先用工具而非臆测。
- 上游未配置/未启用/不支持 tools → 明确错误。

**修改 `backend/routers/ai.py`**：`POST /api/ai/chat`（SSE）、`POST /api/ai/conversations/{id}/answer`、`DELETE /api/ai/conversations/{id}`；SSE 事件：`start`、`delta`、`tool_call`、`tool_result`、`ask_user`、`done`、`error`。不要新增依赖，用 FastAPI `StreamingResponse` 手写 SSE。

**修改 `backend/main.py`**：挂载 `ai.router`。

### P1 · 全局 AI 侧边栏（S5）

**修改 `frontend/src/api/client.ts`**：追加 AI 上游类型与 CRUD、SSE 聊天客户端（fetch + ReadableStream 解析 `text/event-stream`）、askUser 回答、重置会话。

**新建 `frontend/src/hooks/useAi.ts`**：上游设置 query/mutation；聊天状态机（发送、流式拼接、tool_call/tool_result/ask_user 事件、回答、重置）；不保存 API Key。

**新建 `frontend/src/components/AiSidebar.tsx`**：

- 全局可开合侧边栏（固定右侧抽屉），`Layout.tsx` 挂载。
- 显示当前 AI 选择的计划（只读指示，可点击跳转 `/plans`）；AI 自选计划，不要求用户指定。
- 对话消息、流式输出、工具调用卡片（名称+参数摘要+结果摘要）、askUser 卡片。
- askUser 卡片：选项按钮（支持多选）、自由输入、「聊聊这一点」；提交后关闭卡片。
- 「清空会话」、错误提示、上游未配置时跳转设置。
- 不引入新 UI 框架，沿用内联样式。

**新建 `frontend/src/pages/SettingsPage.tsx`**：

- 路由 `/settings`（受保护）。
- 上游列表：新增/编辑/删除/启用；字段：名称、base_url、模型、API Key（输入后不回显）、是否支持 tools 的测试结果。
- 保存后 API Key 只显示「已保存」；提供「测试连接」。
- 页面说明：Key 加密保存在本机，测试 Key 不应提交。

**修改 `frontend/src/App.tsx` / `Layout.tsx`**：新增 `/settings` 路由与导航；挂载全局 AI 侧边栏。

**修改 `frontend/src/pages/PlansPage.tsx` / `hooks/usePlans.ts`**：增加版本历史面板（列表、来源、时间、回滚）；回滚后刷新计划与分析。

### P2 · 端到端验收与收尾（S6）

- 后端/前端自动化测试全量通过。
- 用 `DEEPSEEK_API_KEY` 环境变量做真实模型端到端测试（脚本放 `/tmp` 或测试目录，Key 不落库）：
  - 「晚上没课」：通过通用查询/约束/优化器构造计划并断言 9-12 节无课。
  - 「最少早八」：断言 1-2 节课程数最小化。
  - 「最有趣代理」：按类别/关键词/热度代理构造，并记录「不等于真实有趣」。
  - 强选不可选课程；版本回滚；askUser 暂停/答案恢复。
- 全新上下文 subagent 实际操作全局侧边栏/AI 工具，产出可用性报告。
- 全仓库密钥泄漏检查：`grep` `sk-` 与已知 Key 前缀，确认未入库；日志脱敏检查。
- 更新摘要、稳定知识与报告；`sub_repo` 提交。

### 将修改的文件

- `选课工具/backend/models/schemas.py`
- `选课工具/backend/config.py`
- `选课工具/backend/requirements.txt`
- `选课工具/backend/main.py`
- `选课工具/backend/plans/store.py`
- `选课工具/backend/routers/plans.py`
- `选课工具/backend/routers/ai.py`（先创建后扩展）
- `选课工具/frontend/src/api/client.ts`
- `选课工具/frontend/src/hooks/usePlans.ts`
- `选课工具/frontend/src/pages/PlansPage.tsx`
- `选课工具/frontend/src/App.tsx`
- `选课工具/frontend/src/components/Layout.tsx`

### 将创建的文件

- `选课工具/backend/plans/metrics.py`
- `选课工具/backend/plans/optimizer.py`
- `选课工具/backend/plans/tools.py`
- `选课工具/backend/ai/__init__.py`
- `选课工具/backend/ai/crypto.py`
- `选课工具/backend/ai/providers.py`
- `选课工具/backend/ai/agent.py`
- `选课工具/backend/routers/ai.py`
- `选课工具/backend/tests/test_metrics.py`
- `选课工具/backend/tests/test_optimizer.py`
- `选课工具/backend/tests/test_plan_versions.py`
- `选课工具/backend/tests/test_ai_crypto.py`
- `选课工具/backend/tests/test_ai_providers.py`
- `选课工具/backend/tests/test_ai_agent.py`
- `选课工具/frontend/src/hooks/useAi.ts`
- `选课工具/frontend/src/components/AiSidebar.tsx`
- `选课工具/frontend/src/pages/SettingsPage.tsx`
- 摘要与报告（经 omd）

### 将删除的文件

无。

## §4 约束与注意事项

- **真实选课永久禁入**：工具注册表硬编码白名单；启动时断言不含 `select`/`grab`；测试覆盖。
- **密钥**：Fernet 加密落盘，主密钥文件 `0600`；GET 只返回 `has_api_key`；错误信息与日志不含 Key；测试 Key 只从 `DEEPSEEK_API_KEY` 读取，不写文件、不进提交。
- **仅原生 tools**：不支持 `tools` 的上游在 `providers/test` 与首次对话时明确报错；不做 JSON 降级。
- **版本历史**：所有变更快照，最多 50/计划；恢复生成新版本；快照与写入同锁原子。
- **AI 自选计划**：侧边栏不要求用户指定计划；AI 通过工具创建/切换；UI 只读显示当前计划，可跳转查看。
- **askUser**：一次只能有一个 pending 问题；重复回答/并发回答���回 409；`discuss=true` 关闭问题并转为普通消息；会话重置清空 pending。
- **性能**：工具结果裁剪；课程查询限制条数；Agent 最大轮次；SSE 不阻塞事件循环（HTTP 用 httpx 异步流）。
- **错误处理**：上游 401/429/超时、无 active 上游、工具异常都要转成可读 SSE `error`；不泄漏 Key 与堆栈。
- **测试场景不是功能**：不新增 `evening-free`/`min-early`/`interesting` 专用端点；通过通用 `CourseQuery`/`OptimizeConstraints`/`PlanMetrics` 组合。
- **依赖**：后端仅新增 `cryptography`；前端不新增依赖（SSE 手写解析、侧边栏内联样式）。
- **文档通道**：摘要/知识/报告只经 `omd edit`。

## §5 代码量估计

| 文件 | 变化量（行） |
|------|-------------|
| `backend/models/schemas.py` | +180 ~ +240 |
| `backend/config.py` | +50 ~ +70 |
| `backend/plans/store.py` | +160 ~ +220 |
| `backend/plans/metrics.py` | +100 ~ +140 |
| `backend/plans/optimizer.py` | +220 ~ +300 |
| `backend/plans/tools.py` | +300 ~ +400 |
| `backend/ai/crypto.py` | +70 ~ +100 |
| `backend/ai/providers.py` | +180 ~ +240 |
| `backend/ai/agent.py` | +350 ~ +480 |
| `backend/routers/ai.py` | +160 ~ +220 |
| `backend/routers/plans.py` | +140 ~ +200 |
| `backend/tests/*` | +600 ~ +800 |
| `frontend/src/api/client.ts` | +220 ~ +300 |
| `frontend/src/hooks/useAi.ts` | +220 ~ +300 |
| `frontend/src/components/AiSidebar.tsx` | +400 ~ +520 |
| `frontend/src/pages/SettingsPage.tsx` | +260 ~ +340 |
| `frontend/src/pages/PlansPage.tsx` | +80 ~ +120 |
| `frontend/src/hooks/usePlans.ts` | +30 ~ +50 |
| `App.tsx` / `Layout.tsx` | +10 ~ +20 |

合计源码净增约 **3500 ~ 4700 行**（不含摘要/报告）。**代码量漂移警报**：实际偏离 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- **能力隔离可证明**：工具注册表白名单 + 测试断言，不靠提示词约束。
- **密钥全链路脱敏**：任何日志、异常、响应、前端 state、文档、测试输出都不出现明文 Key；测试输出统一打码。
- **会话状态机正确**：askUser 暂停/恢复幂等；并发回答 409；流式中断可重试；清除会话彻底。
- **可回滚**：每次计划变更都有版本；AI 的批量/优化写入也走版本化路径。
- **可解释**：优化器输出的硬约束、目标分、剪枝说明可读；指标字段定义清晰。
- **确定性**：优化器与指标在相同输入下可复现；不引入随机性（或固定种子）。
- **兼容性**：仅原生 tools，但正确处理 OpenAI 兼容流式 tool_calls 增量拼接。
- **用户体验**：侧边栏不遮挡主要操作；流式增量渲染；工具调用与 askUser 卡片清晰。

## §7 疑问

已与用户确认：

- 本次一个任务分阶段完成全部目标（用户明确要求）。
- API Key 加密落盘；新增设置页管理多个上游、指定模型，可启用其一（用户明确）。
- 主密钥用本机文件（用户选择）。
- AI 可自动修改模拟计划（用户选择），所有变更快照、保留版本历史（用户选择）。
- AI 自选计划，不需要用户指定；侧边栏只读显示（用户明确）。
- 新增 `askUser` 工具：选项点击、自由输入、「聊聊这一点」（用户明确）。
- 仅原生 tools，不做 JSON 降级（用户选择）。
- 「晚上没课 / 最少早八 / 最有趣」是测试场景，不是产品功能（用户明确纠正）；不得为此写专用接口。
- 测试可用用户提供的 DeepSeek Key，仅经 `DEEPSEEK_API_KEY` 环境变量使用，不落库（用户提供）。
- 实现层默认决策：Fernet + 本机主密钥文件 0600；版本上限 50；Agent 最大 12 轮；对话历史 40 条；侧边栏全局抽屉。

## §8 测试流程

| 用例 | 操作 | 通过标准 |
|------|------|---------|
| T1 指标 | `test_metrics.py`：空计划、早/晚课、跨周次、evening_free/free_day | 计数与布尔值符合定义 |
| T2 优化器 | `test_optimizer.py`：禁令时段、max_early、学分上下限、类别偏好、无解 | 约束全部满足；确定性；无解明确返回 |
| T3 版本历史 | `test_plan_versions.py`：每次变更生成版本、上限裁剪、恢复生成新版本、原子性 | 版本顺序/来源/恢复正确 |
| T4 加密 | `test_ai_crypto.py`：首次生成主密钥、0600/0700、加解密、错误密钥失败 | 文件权限正确；明文不落盘 |
| T5 上游 | `test_ai_providers.py`：多上游 CRUD、启用、删除 active、GET 不返回 Key | 契约与隔离正确 |
| T6 Agent（mock） | `test_ai_agent.py`：mock OpenAI 流式响应，覆盖普通回复、多工具调用、最大轮次、ask_user 暂停/回答/聊聊、无上游、上游不支持 tools | 事件序列与状态正确；无明文 Key |
| T7 前端 | `cd 选课工具/frontend && npm run build && npm run lint` | 构建成功；0 error |
| T8 真实模型 E2E | 用 `DEEPSEEK_API_KEY` 跑脚本：晚上没课、最少早八、有趣代理、强选、回滚、ask_user | 场景可达成或明确记录数据缺口；Key 不出现在输出/文件 |
| T9 安全 | `grep -R "sk-"`、日志检查、注册表断言 | 仓库无 Key；工具表无 select/grab |
| T10 侧边栏实测 | 全新 subagent 实际操作侧边栏与工具，产出可用性报告 | 目标可达性、缺口与歧义清晰 |

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| S1 工具层 | T1、T2、T3 通过 | 修正后重跑 |
| S2 版本历史 | T3 通过；版本端点可用 | 修正后重跑 |
| S3 上游设置 | T4、T5 通过；前端设置页 build | 修正后重跑 |
| S4 Agent | T6 通过；SSE/askUser 状态正确 | 修正后重跑 |
| S5 侧边栏 | T7 通过；侧边栏与设置页可渲染 | 修正后重跑 |
| S6 收尾 | T8、T9、T10 有结果或遗留说明；报告完成 | 补齐后提交 |

## §9 提交约束

源码、摘要、稳定知识与报告捆绑提交；由 S6 的 `sub_repo` 门禁执行 `git add -A` 与 `git commit`（答案 `.`）。不得提交 `.omd/`、`node_modules/`、`dist/`、`__pycache__/`、运行缓存、测试临时脚本或任何 API Key。

## §10 实施者打勾 checklist

- [ ] §3 S1 通用查询/指标/预览/批量/优化器完成，无场景专用接口
- [ ] §3 S2 所有计划变更产生版本，最多 50，恢复生成新版本
- [ ] §3 S3 多上游设置页 + Fernet 加密 + 主密钥 0600 + GET 不回显 Key
- [ ] §3 S4 Agent 仅原生 tools，SSE 事件完整，askUser 暂停/恢复/聊聊正确
- [ ] §3 S4 工具注册表不含真实选课/抢课，测试断言
- [ ] §3 S5 全局侧边栏 + 计划只读指示 + 设置页路由
- [ ] §8 T1–T10 执行并记录；T8 使用环境变量 Key、输出脱敏
- [ ] §9 报告完成，`sub_repo` 提交；仓库无 Key
