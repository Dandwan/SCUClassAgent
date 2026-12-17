# 014 — 修复 AI 对话 500、评价库导入与选中概率

## §1 概述

修复三个用户可见故障：AI 对话请求稳定返回 500 Internal Server Error；评价库 zip 导入被误报“zip 文件已损坏或格式不正确”；课程选中概率在未刷新已选人数时把 1/50 显示为 100%。三处均已在本机复现并定位到具体代码行。修复后跑全量服务端测试、类型检查、前端构建与 lint，并构建 Linux 与 Windows 桌面产物（Windows 在 `ssh mypc` 上原生构建，产物留在 mypc）。

### ⚠️ 本任务的核心风险与警告

- ⚠️ AI 对话 500 的根因是 SSE 流被 `request.raw` 的 `close` 事件提前销毁：POST 请求体读取完成时 `IncomingMessage` 就会触发 `close`，导致流在发送前 `Premature close`，随后错误处理尝试以 `text/event-stream` 头发送 JSON 对象而再次抛错。修复必须监听**响应** `reply.raw` 的 `close`，不能简单删掉监听（否则客户端断开会泄漏流）。
- ⚠️ 评价库导入的根因是 `@fastify/multipart` 默认 `fileSize = fastify bodyLimit（1 MB）`，数 MB 的 zip 被静默截断，`unzipSync` 失败后统一报“zip 文件已损坏”。只改错误文案会掩盖真正问题，必须放大单请求限制并检查 `truncated`。
- ⚠️ 概率修复会改变既有数值口径（未刷新人数时不再恒为 100%），必须前后端与计划分析同口径同步修改，否则课程卡、筛选、计划分析三处互相矛盾。已有 `desktop/electron-builder.yml`、`desktop/package.json` 的未提交改动（`electronVersion`、`homepage`）与构建相关，必须保留并纳入提交，不得回退。

## §2 触发停下报告的红线

- 若修复 AI SSE 需要改动 AI 工具白名单、真实选课/抢课路径或提示词，立即停下报告。
- 若为放大 multipart 限制需要修改全局 `bodyLimit` 或影响非评价导入的接口，停下报告并改为单请求 `request.file({ limits })`。
- 若概率口径调整导致超过 30% 的既有测试需要重写（而非调整期望值），停下报告。
- Windows 构建立即失败且 `ssh mypc` 不可用或环境缺少 Node/依赖，记录为遗留并向用户报告，不擅自在 Linux 上交叉构建冒充原生构建。
- 代码量偏离估算 ≥30% 时逐文件核对并停下报告。

## §3 文件变更指导

### 将修改的文件

**P0 — AI 对话 500（s1）**

- `选课工具/server/src/routers/ai.ts`：`sendSse` 中把 `request.raw.on("close", ...)` 改为监听 `reply.raw.on("close", ...)`，仅在 `!reply.raw.writableFinished` 且流未销毁时 `readable.destroy()`；给 `readable` 增加 `error` 处理，记录日志并在响应未结束时可安全结束底层的响应，避免错误冒泡进 Fastify 后以 SSE 头序列化 JSON。
- `选课工具/server/tests/routers.ai.test.ts`：保留现有 `inject` 用例，新增真实 HTTP 集成用例：`app.listen({port:0, host:'127.0.0.1'})` 后用 `fetch` 发起 `POST /api/ai/chat`，断言状态 200、`content-type` 含 `text/event-stream`、响应体含 `event: start`/`event: done`。该用例必须在修复前失败、修复后通过。

**P0 — 评价库导入（s2）**

- `选课工具/server/src/routers/ratings.ts`：`request.file()` 改为 `request.file({ limits: { fileSize: maxBytes } })`（`maxBytes` 由 `settings.ratingsMaxZipMb` 换算，至少 1）；读取循环后检查 `file.file.truncated`，截断时返回 413 可读错误（`zip 超过大小限制（N MB）`）；保留现有总字节数兜底。
- `选课工具/server/tests/routers.ratings.test.ts`：新增一个**大于 1 MB**（Fastify 默认 bodyLimit）的合法 zip 上传用例，用 `fflate.zipSync` 现场生成 manifest + 三个 jsonl（字段、sha256、行数满足 `loader` 校验，正文足够大使压缩后仍 >1 MB），断言导入成功；再补一个截断/超限用例断言 413。测试只写系统临时目录，不联网。

**P0 — 选中概率（s3）**

- `选课工具/server/src/routers/courses.ts` 的 `selectionProbability`：保持 `capacity <= 0 → 0`、直选模式不变；未刷新人数（`enrolled <= 0`）时回退 `enrolled = max(0, capacity - remaining)`；回退后仍 `<= 0` 才返回 1；其余 `clamp(remaining / enrolled, 0, 1)`。
- `选课工具/frontend/src/pages/CoursesPage.tsx` 的 `calcProbability`：与后端完全同一公式与边界。
- `选课工具/server/src/plans/analysis.ts` 的 `selectionProbability`：与课程概率同口径（`PlanItem` 使用其 `capacity/remaining/enrolled`），保持 forced/schedule/locked/required 与 `selectable == false` 的既有优先语义，禁止 NaN/Inf。
- `选课工具/server/tests/routers.courses.test.ts`、`选课工具/server/tests/plans.analysis.test.ts`：补 `remaining=1, capacity=50, enrolled=0 → 约 0.02`、`enrolled=10, remaining=5 → 0.5`、直选、capacity 为 0 等用例，更新因口径变化需要调整的期望值。

**P1 — 文档**

- `docs/development-status/summaries/` 下对应源码摘要（ai router、ratings router、courses router、analysis、CoursesPage）由各 stage 更新。
- `docs/development-status/knowledge/规范.md`：更新选中概率口径（enrolled 缺失时用 capacity - remaining 回退）、评价导入单请求大小限制与 truncated 校验、AI SSE 关闭监听对象。
- `docs/development-status/knowledge/模块设计.md`：如需补充 AI SSE 与导入行为说明。

**P2 — 构建（s4，不改源码）**

- 保留并提交 `选课工具/desktop/electron-builder.yml`、`选课工具/desktop/package.json` 的既有改动。
- Linux：`cd 选课工具/desktop && npm run dist`，产出 AppImage 与 deb。
- Windows：通过 `ssh mypc` 在远端原生构建（先探测远端系统、Node 与仓库位置；缺失时同步源码并安装依赖），产物留在 mypc，不拉回本机、不进入版本库。

### 将创建的文件

- 无新增源文件；测试用例加固到既有测试文件。

### 将删除的文件

- 无。

## §4 约束与注意事项

- 不改变 AI 工具白名单，不触及真实选课/抢课端点；SSE 事件名仍为 `start/delta/tool_call/tool_result/ask_user/done/error`。
- multipart 限制只作用于 `POST /api/ratings/import`，不修改全局 `bodyLimit`，不影响其他接口。
- 概率公式前后端、计划分析三处一致；任何分支不得产生 NaN/Infinity，结果范围 0–1；`capacity <= 0` 仍为 0。
- 测试不联网、不使用真实凭据或 API Key；HTTP 集成测试只监听 `127.0.0.1` 随机端口，结束后关闭 app。
- 构建产物（`desktop/build`、`desktop/release`、`dist`、`node_modules`）不进入版本库。
- 不删除、不回退用户已有的未提交改动；不清理用户运行数据（除用户明确同意外不做数据迁移/删除）。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| server/src/routers/ai.ts | ~460 | +15 | ~475 |
| server/tests/routers.ai.test.ts | ~600 | +80 | ~680 |
| server/src/routers/ratings.ts | ~500 | +12 | ~512 |
| server/tests/routers.ratings.test.ts | ~900 | +90 | ~990 |
| server/src/routers/courses.ts | ~800 | +10 | ~810 |
| server/src/plans/analysis.ts | ~800 | +10 | ~810 |
| frontend/src/pages/CoursesPage.tsx | ~1800 | +6 | ~1806 |
| server/tests/routers.courses.test.ts | ~700 | +40 | ~740 |
| server/tests/plans.analysis.test.ts | ~700 | +20 | ~720 |
| knowledge/规范.md、摘要 | — | +60 | — |

合计：约 340 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- SSE：客户端断开时释放流；上游异常只以 `error` 事件结束，不把堆栈或 Key 写入响应；真实 HTTP 请求不得再出现 `ERR_STREAM_PREMATURE_CLOSE` 或 `FST_ERR_REP_INVALID_PAYLOAD_TYPE`。
- 导入：完整读取 >1 MB 的合法 zip；超过配置上限返回 413 且不写任何数据；截断检测与大小校验都要有可读中文错误；失败回滚旧数据。
- 概率：1/50（`remaining=1, capacity=50, enrolled=0`）显示约 2%，不再是 100%；刷新人数后使用真实 `enrolled`；筛选与排序使用同一数值。
- 并发：不改动导入与计划的串行锁语义；测试中临时目录清理干净。
- 安全：日志与响应不出现 API Key、密码、Cookie 或评价正文。

## §7 疑问

所有疑问已在方案打磨阶段通过与用户反复确认解决，无遗留模糊点。用户已提前确认本方案并授权自动模式执行。

## §8 测试流程

1. `cd 选课工具/server && npm test`：全量通过，新增用例覆盖上述三个回归。
2. `cd 选课工具/server && npm run typecheck`。
3. `cd 选课工具/frontend && npm run build && npm run lint`。
4. 真实 HTTP 冒烟：临时启动服务（独立端口），`curl -F` 上传真实评价库 zip 断言成功；`curl -X POST /api/ai/chat` 断言 SSE 200（无上游时也应返回流内可读 error 事件，而不是 500）。
5. 构建：Linux `npm run dist`；Windows `ssh mypc` 原生构建并确认产物留在 mypc。
6. 残留检查：临时服务进程全部停止；`git status` 不包含构建产物；未跟踪测试文件为零。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 新增真实 HTTP 用例修复前失败、修复后通过；AI SSE 不再 500 | 停下报告根因与阻塞点 |
| s2 | >1 MB 合法 zip 导入成功；超限 413；测试全绿 | 停下报告，不降低测试强度 |
| s3 | 前后端与 plan 分析公式一致，相关测试通过；1/50 ≈ 2% | 停下报告口径分歧 |
| s4 | 服务端全量测试与 typecheck、前端 build/lint 通过；Linux 与 Windows 产物均在对应环境原生构建 | 记录环境阻塞并向用户报告 |

## §9 提交约束

代码变更、摘要更新、被依赖关系修复、交接记录必须捆绑在同一提交内。提交前确认 `desktop/electron-builder.yml` 与 `desktop/package.json` 的既有构建改动被包含；不得提交构建产物、`teacher-rating/` 子仓库内容或未跟踪的 `主页面.png`（除非用户明确要求）。

## §10 实施者打勾 checklist

- [ ] §3 s1：`sendSse` 监听 `reply.raw` close，真实 HTTP 测试通过
- [ ] §3 s2：单请求 multipart `fileSize` 放大 + `truncated` 检查 + >1 MB zip 测试
- [ ] §3 s3：三处概率公式统一并测试（1/50 ≈ 2%）
- [ ] §3 文档：摘要与 `knowledge/规范.md` 更新
- [ ] §8 全量测试、typecheck、前端 build/lint
- [ ] §8 Linux 与 Windows（ssh mypc）原生构建
- [ ] §9 单提交，包含既有构建配置改动
