# 018 — 全量人数刷新与 Agent 刷新工具

## §1 概述

让已选人数覆盖全部课程：全量获取课程时自动刷新人数、点「刷新人数」刷新所有缓存课程；新增 Agent 只读工具（抓取课程列表、刷新人数），并在工具提示中要求记录超过 12 小时时先刷新。同时修复 DeepSeek 官方模型被误判为「不支持原生 tools」的问题。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 全量约 6400 门课程逐门查询教务，串行会超过 3 分钟且易被教务限流。必须使用**可配置的并发上限（默认 8）**、失败跳过并记录日志；禁止无限并发。
- ⚠️ 全量刷新是长请求（约 20–60 秒）。前端普通请求默认 15 秒超时，必须显式提高；否则表现为「刷新瞬间失败/无变化」。
- ⚠️ Agent 获得刷新能力后仍**不得包含真实选课/抢课**；工具名不得含 `select`/`grab`，注册表自检必须保持。
- ⚠️ 已实测：DeepSeek 官方 `deepseek-flash` 对探测、首轮工具调用、工具结果回传第二轮均返回 200。误报是 `classifyHttpError` 把「400 且响应体含 tool」一律当作「不支持原生 tools」；不得照抄此判定。

## §2 触发停下报告的红线

- 若并发刷新导致教务明确限流/封禁（连续 429 或大量超时），立即降低并发并停下报告。
- 若前端全量刷新需要新增任务队列/后台作业系统等架构级组件，停下报告讨论。
- 若 Agent 工具实现需要突破只读边界（写计划以外状态、真实选课），立即停下。
- 若 DeepSeek 真实错误需要用户更换模型才能解决，停下报告并附上游原始错误。
- 代码量偏离估算 ≥30% 时必须逐文件核对并停下报告。

## §3 文件变更指导

### 将修改的文件

**P0 后端（s1）**

- `选课工具/server/src/config.ts`：新增 `ENROLLMENT_REFRESH_CONCURRENCY`（默认 8，范围 1–16）与 `ENROLLMENT_STALE_SECONDS`（默认 43200 = 12 小时）。
- `选课工具/server/src/scraper/courses.ts`：
  - 将 `batchFetchEnrollments` 改为可配置并发的实现（保留原函数导出以兼容），新增 `refreshEnrollments(client, courses, { concurrency, planCode, baseUrl, onProgress })`：就地更新 `course.enrolled`，失败跳过，返回 `{updated, failed}`。
  - 新增 `getCachedPlanCode()` 已有；`fetchAvailableCourses` 在网络抓取并写缓存后，若缓存人数记录过期/缺失且 `refreshEnrollments !== false`，调用并发刷新并再次写缓存（含 `enrollmentsUpdatedAt`）。缓存命中且人数新鲜时不刷新。
- `选课工具/server/src/cache/cacheManager.ts`：缓存条目新增可选 `enrollmentsUpdatedAt`；`set` 接受该值或从课程更新时写入；`updateEnrollments` 写入当前时间；新增 `getEnrollmentsUpdatedAt(mode)` 与 `isEnrollmentStale(mode, maxAgeSeconds)`。
- `选课工具/server/src/routers/courses.ts`：
  - `GET /courses` 全量/强制刷新路径触发的 `fetchAvailableCourses` 默认刷新人数（通过选项）。
  - `POST /courses/refresh-enrollments` 使用并发实现（默认 8），响应增加 `updated`、`failed`、`updated_at`。
  - `PATCH /courses/cache/enrollments` 写回时更新 `enrollmentsUpdatedAt`。

**P0 前端（s2）**

- `选课工具/frontend/src/api/client.ts`：`refreshEnrollments` 支持超时参数（300 秒）；新增批量刷新函数（按 500 分批顺序调用）。
- `选课工具/frontend/src/pages/CoursesPage.tsx`：
  - 「刷新人数」改为取当前模式**全部缓存课程**（`fullState.courses` / `fullCachedCourses`），分批（500/批）调用，逐批合并 `fullState`、React Query 缓存并 PATCH 持久化；按钮显示 `刷新中 x/y`。
  - 全量获取（强制刷新/首次全量）请求超时提高并在抓取期间显示「同步人数中」。
- `选课工具/frontend/src/components/CourseCard.tsx`：卡片中间进度条宽度改为按选中概率 `selection_probability`（0–1）显示，不再用 `remaining / capacity`；名额数字仍为「余量 / 已选人数」，`low` 颜色仍按余量判断。

**P0 Agent（s3）**

- `选课工具/server/src/ai/tools.ts`：为 `PlanTools` 增加 `refreshEnrollments` 与 `syncCourses`（只读教务 + 写缓存），返回裁剪后的摘要。
- `选课工具/server/src/ai/agent.ts`：
  - 新增工具 `refresh_enrollments`（可选 `course_codes`，最多 500；不传则刷新当前 mode 全部缓存）与 `sync_courses`（`mode`、`refresh_enrollments`）。
  - 工具 description 必须写明：人数记录超过 12 小时（`stale=true`）或未知时，先调用刷新；不要用过期数据下结论。
  - `search_courses` 结果附带 `enrollments_updated_at` 与 `stale` 字段。
  - 保持名称不含 `select`/`grab`；更新 `TOOL_NAMES` 自检与测试断言。

**P0 DeepSeek 误报（s4）**

- `选课工具/server/src/ai/agent.ts`：
  - `classifyHttpError`：仅当上游明确表达不支持（如 `not supported` / `does not support` 且含 `tool`/`function`）才返回「不支持原生 tools」；其余 400/422 返回「上游请求被拒绝：<脱敏摘要>」。
  - 请求前规范化 `tool_calls`：`arguments` 为空补 `"{}"`；确保 `tool_call_id`、`content` 类型正确；记录上游 4xx 响应体摘要到日志（截断、脱敏，不含 Key）。
- `选课工具/server/src/ai/providers.ts`：探测结果区分「未返回工具调用」与「明确不支持」，不改变成功语义。

**P1 文档/测试（各 stage + s5）**

- 测试：并发刷新（限流/失败跳过）、缓存新鲜度与 12 小时判定、全量获取触发刷新、前端分批合并（构建/lint）、Agent 工具注册与 12 小时提示、400 含 tool 的错误分类与请求规范化。
- `knowledge/规范.md`、`模块设计.md`、`背景.md` 与相关摘要、`tasks/018-.../report.md`。

### 将创建的文件

- 无新增源文件（测试补在既有文件）。

### 将删除的文件

- 无。

## §4 约束与注意事项

- 并发默认 8，可通过环境变量调整；不得无限并发；失败跳过并汇总。
- 全量刷新是只读教务「查人数」，不得触发选课/抢课；Agent 工具白名单自检保持。
- 缓存新增字段向后兼容，旧文件缺字段按「未知/过期」处理但不得因此丢掉课程数据。
- 前端长请求必须显式设置超时；不得让默认 15 秒超时截断刷新。
- 全量刷新期间避免重复触发（前端按钮禁用/后端单飞）。
- 不打印 Cookie/API Key；上游错误摘要脱敏并截断。
- 不打包安装包。

## §5 代码量估计

| 文件 | 变化量 |
|------|--------|
| config.ts | +15 |
| scraper/courses.ts | +80 |
| cache/cacheManager.ts | +45 |
| routers/courses.ts | +40 |
| ai/tools.ts | +90 |
| ai/agent.ts | +120 |
| ai/providers.ts | +20 |
| frontend/api/client.ts | +35 |
| frontend/pages/CoursesPage.tsx | +80 |
| tests（6–8 个文件） | +220 |
| 文档/摘要 | +120 |

合计：约 865 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 并发刷新：单门失败不影响整批；记录 updated/failed；429 时降速或停止并报告。
- 全量获取：人数刷新失败不阻断课程列表返回（降级为旧值/0）。
- Agent：工具结果必须裁剪（不返回 6400 条）；`stale` 判定基于 `enrollmentsUpdatedAt`，缺失视为过期；提示词只是辅助，工具行为本身必须可用。
- DeepSeek：错误信息不再误报；真实 400 错误可读且脱敏；工具轮次消息结构符合 OpenAI 兼容协议。
- 前端：分批刷新逐批落地，刷新页面后人数仍保留。

## §7 疑问

已确认（用户主动提出）：
1. 全量获取要刷新人数。
2. 点刷新人数刷新所有课程。
3. Agent 要能主动全量同步与刷新人数，并提示「记录超过 12 小时先刷新」。
4. DeepSeek 官方模型支持 tool calling，当前提示是误报。

自动模式下自主采用：并发默认 8、前端 500/批、全量请求超时 300 秒、12 小时过期阈值。

## §8 测试流程

1. `cd 选课工具/server && npm test && npm run typecheck`。
2. `cd 选课工具/frontend && npm run build && npm run lint`。
3. 真实冒烟（本机登录会话）：全量获取后抽查 3 门课程的 `enrolled` 与教务 `viewXkCount` 一致；点击刷新人数覆盖全部缓存课程；Agent 工具调用刷新后 `updated_at` 更新。不得执行真实选课。
4. DeepSeek：用真实 Key 仅验证错误分类逻辑（不联网测试）+ 手动冒烟一次聊天工具调用。
5. 不构建安装包。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 并发刷新、缓存新鲜度、全量获取触发；测试通过 | 停下报告 |
| s2 | 全量分批刷新与超时；build/lint 通过 | 停下报告 |
| s3 | Agent 工具可用、12 小时提示、白名单自检 | 停下报告 |
| s4 | 400 含 tool 不再误报，请求规范化；测试通过 | 停下报告 |
| s5 | 全量测试、知识库、单提交 | 停下报告 |

## §9 提交约束

各 stage 的代码、测试、摘要、知识库与报告捆绑提交；不包含构建产物。最终由 sub_repo 门禁提交。

## §10 实施者打勾 checklist

- [ ] 并发刷新（默认 8）与失败跳过
- [ ] 缓存 `enrollmentsUpdatedAt` 与 12 小时判定
- [ ] 全量获取自动刷新人数
- [ ] 前端分批刷新全部课程 + 长超时 + 进度
- [ ] Agent `refresh_enrollments` / `sync_courses` + 12 小时提示
- [ ] 修复 DeepSeek 误报与工具请求规范化
- [ ] 测试、typecheck、build/lint 通过
- [ ] 知识库与摘要更新
