# 013 — 本地数据落盘与课程位置筛选

## §1 概述

把登录账号密码从浏览器 localStorage 迁移到应用统一的本地数据目录（Fernet 加密落盘），运行数据统一到平台标准目录并自动迁移旧数据；设置页新增「本地数据」页签，支持打开数据目录与二次确认后清空全部本地数据。同时修复四处现存问题（恒定课表因空 JSON body 无法建立、顶栏导航胶囊文字偏高、概览课表被折叠、「打开教务处」会换主机导致重新登录），修正选中概率公式为「课余量 ÷ 已选人数」，并为可选课程新增「按课程位置筛选」：弹窗课表标注已选课程，用户点击 7×12 格子筛选上课时间完全落在所选格子内的课程，Agent 的 `search_courses` 同步支持相同语义。桌面端启动后默认用系统浏览器打开 WebUI。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **数据目录迁移不能丢数据**：默认数据目录从 `~/.cache/scu-course-tool` + `~/.config/scu-course-tool` 统一为平台标准目录。启动时必须幂等迁移旧计划、会话、课程缓存、AI 配置与主密钥、评价库、应用设置；迁移失败不得启动成「看似空数据」而不报告。旧目录中未知文件不得删除。
- ⚠️ **凭据是最高敏感数据**：密码加密落盘（Fernet，复用主密钥），凭据相关 API 只允许回环地址访问；任何日志、错误、响应（列表接口）都不得出现明文密码或密文；不得再写 localStorage。
- ⚠️ **恒定课表修复是协议修复不是功能重写**：根因是前端 `request` 对所有请求强制 `Content-Type: application/json`，但 `POST /plans/constant/from-schedule` 等没有 body，Fastify 以 `Body cannot be empty...` 400 拒绝。修复必须覆盖所有无 body 的 POST/PATCH/DELETE 调用，不能只给单一端点补 `{}`。
- ⚠️ **位置筛选语义固定为「完全落在所选格子内」**（用户已确认）：课程所有上课节次都必须属于所选格子集合；Agent 与前端必须使用同一语义，且不得影响既有 `weekdays` / `period_from` / `period_to` 参数的兼容行为。
- ⚠️ **「打开教务处」必须同源**：现有 `http://localhost:8000/` 与 `http://127.0.0.1:8000` 是不同 host，签名 `sid` cookie 不共享，导致新窗口重新登录。改为同源教务路径（`/student/index`，透明代理会复用当前会话的教务 Cookie）。
- ⚠️ **清空本地数据不可逆**：必须仅回环可调用、前端二次确认并明确列出清理范围（计划、缓存、会话、凭据、AI 配置与密钥、评价库、应用设置），清空后提示重启应用。
- ⚠️ **选中概率公式变更口径统一**：旧脚本 `~/Localsend/选课/计算选课概率/t.py` 的口径是 `课余量 / 已选人数`，用户明确要求 `enrolled == 0` 时直接视为 100%。当前前后端均为 `remaining / capacity`，任务要求改为 `remaining / enrolled`，结果 clamp 到 0–1；直选模式仍按余量 > 0 → 100%。全量缓存默认 `skip_enrollments=true`，课程 JSON 不携带已选人数，因此在用户点击「刷新人数」之前概率为 100%；刷新后用 `viewXkCount` 返回的实时人数覆盖，并同步更新 React Query 缓存与后端缓存，使概率立即重算且刷新页面后仍保留。前后端必须同一公式，且不得影响概率排序与概率区间筛选的字段语义。

## §2 触发停下报告的红线

- 旧数据迁移后，任何既有计划文件、`ai_master.key`、`ai_providers.json`、评价库 manifest/jsonl 或 `app.json` 出现丢失、损坏或字段改写，立即停下报告。
- 任何凭据明文进入磁盘（除内存）、日志、错误文本、HTTP 响应（除 `resolve` 端点按单账号返回密码）或 git 历史，立即停下报告。
- 凭据、清空数据、打开目录等敏感端点可从非回环地址成功调用，立即停下报告。
- 恒定课表建立/同步仍返回 `Body cannot be empty...`，或修复方式导致带 body 的 JSON 请求解析行为变化，立即停下报告。
- 位置筛选对同一课程在前端与 Agent 给出不一致结果，或改变 `weekdays`/`period_from`/`period_to` 的既有语义，立即停下报告。
- 选中概率前后端公式不一致、出现除零/NaN/负数，或概率排序与区间筛选因此错乱，立即停下报告。
- 概览页课表仍为两节一行的折叠网格，或顶栏导航胶囊仍偏离文字基线，立即停下报告。
- 打开教务处仍打开异源地址或仍要求重新登录，立即停下报告。
- `npm test`、`tsc --noEmit`、前端 `npm run build` / `npm run lint` 任一失败且未修复，不得进入下一阶段。
- 实际代码量偏离 §5 估算 ≥30% 时，逐文件核对并停下报告。

## §3 文件变更指导

优先级：P0 必须完成；P1 同阶段内完成。实施严格按 route.toml 阶段推进。每个阶段都要为新增/修改的源文件写摘要，并更新至少一份 `knowledge/` 文档。

### 服务端（P0）

**修改 `server/src/config.ts`**
- 新增 `dataDir` 字段与 `defaultDataDir()`：优先 `SCU_DATA_DIR`；Windows `%APPDATA%\scu-course-tool`、macOS `~/Library/Application Support/scu-course-tool`、其余 `$XDG_DATA_HOME/scu-course-tool` 或 `~/.local/share/scu-course-tool`。
- `planStoreDir`、`courseCacheDir`、`ratingsDir`、`appSettingsFile`、`aiConfigDir`、`aiMasterKeyPath`、`aiProvidersFile` 默认值改为基于 `dataDir`；新增 `sessionsDir`（`SESSIONS_DIR`，默认 `dataDir/sessions`）与 `credentialsFile`（`CREDENTIALS_FILE`，默认 `dataDir/credentials.json`）。所有既有环境变量名继续支持且优先。
- 保留模板串等无关配置不变。

**修改 `server/src/proxy/session.ts`**
- 删除硬编码 `DEFAULT_COOKIE_DIR`，`JwSessionManager` 默认目录改为 `settings.sessionsDir`；其余登录态逻辑不变。

**创建 `server/src/dataDir.ts`**（P0）
- `migrateLegacyData()`：幂等迁移 `~/.config/scu-course-tool`（`ai_master.key`、`ai_providers.json`、`ratings/`、`ratings.json`、`app.json`）与 `~/.cache/scu-course-tool`（`sessions/`、`plans/`、`courses/`）到 `settings.dataDir`；仅当目标不存在时移动（rename，`EXDEV` 时递归复制后删除源），逐项容错并记录日志，不删除旧目录中的未知文件。默认目录为 `dataDir` 时不得把新目录误当旧目录。
- 在 `server/src/index.ts` 与桌面/服务启动入口中、服务开始读写数据前调用，失败不影响健康检查但必须记录可读错误。

**创建 `server/src/credentials/store.ts`**（P0）
- 数据结构 `{ version: 1, items: [{ username, password: <Fernet token>, lastUsedAt }] }`，落盘 `settings.credentialsFile`，原子写 0600、目录 0700，`KeyedMutex` 串行化。
- 保存时用 `encryptSecret` 加密密码；列表只返回 `{ username, lastUsedAt }`；`resolve(username)` 解密并返回密码；损坏 JSON 隔离为 `.corrupt-<ts>` 后从空列表恢复；排序按 `lastUsedAt` 降序、单调递增；用户名 trim 后为空拒绝。

**创建 `server/src/routers/credentials.ts`**（P0）
- `GET /api/credentials` → `{ success, data: { items: [{ username, lastUsedAt }] } }`
- `POST /api/credentials` body `{ username, password }` → 保存并返回列表
- `POST /api/credentials/resolve` body `{ username }` → `{ success, data: { username, password } }`；不存在返回 404
- `POST /api/credentials/remove` body `{ username }` → 返回剩余列表
- `POST /api/credentials/clear` → `{ success, data: { cleared: true } }`
- 所有端点先校验 `request.ip` 为回环（`127.0.0.1`/`::1`/`::ffff:127.0.0.1`），否则 403 可读错误；不记录密码与密文。

**创建 `server/src/routers/storage.ts`**（P0）
- `GET /api/settings/storage` → `{ success, data: { dataDir } }`
- `POST /api/settings/storage/open` → 用 `child_process.spawn` 打开数据目录（Linux `xdg-open`、macOS `open`、Windows `explorer`），命令不存在返回 500 可读错误；仅回环。
- `POST /api/settings/storage/clear` → 删除 `settings.dataDir` 下全部条目（保留目录本身，下次使用自动重建），仅回环；失败返回可读错误。响应说明需要重启应用。
- 在 `server/src/app.ts` 注册两个新路由；静态路径不得被 `/plans` 等动态路由遮蔽。

### 前端（P0）

**重写 `frontend/src/utils/credentialStore.ts`**
- 改为异步 API：`listCredentialMetas()`、`resolveCredential(username)`、`upsertCredential(username,password)`、`removeCredential(username)`、`clearCredentials()`；全部走同源 `/api/credentials*`，不读写 localStorage。
- 首次调用时把旧 `scuclass.login.credentials.v1` 中的数据逐条迁移到后端（成功一条删一条）、失败保留旧键；迁移不在模块加载时阻塞，由 LoginPage 触发。

**修改 `frontend/src/pages/LoginPage.tsx`**
- 账号列表改为异步加载与加载态；自动填充/一键填充/删除/清空改为 await 新 API；清空后同步隐藏工具栏。
- 风险提示改为「账号密码加密保存在本机应用数据目录」，移除 localStorage 表述。

**修改 `frontend/src/pages/SettingsPage.tsx` + `frontend/src/styles/pages.css`**
- 新增第五个页签「本地数据」：显示数据目录路径、「打开本地数据」按钮、「清空本地数据」危险按钮（二次确认弹窗，列出范围），操作反馈与错误提示；沿用现有设置页样式 token。
- URL `?tab=data`。

**修改 `frontend/src/api/client.ts`**
- `request` 仅在 `options.body` 存在时附加 `Content-Type: application/json`；无 body 的 POST/PATCH/DELETE 不再发送该头（修复恒定课表等全部空 body 请求）。
- 新增凭据、存储管理类型与封装（`fetchCredentials`、`resolveCredential`、`saveCredential`、`removeCredential`、`clearCredentials`、`fetchStorageInfo`、`openDataDir`、`clearLocalData`）。

**修改 `frontend/src/components/Layout.tsx`**
- 「打开教务处」改为同源 `/student/index` 新窗口打开（带 `noopener`），复用签名 `sid` 与教务 Cookie。

**修改 `frontend/src/styles/layout.css`**
- `.nav-item` 改为 `display: inline-flex; align-items: center; justify-content: center;`，保证 36px 胶囊高度与文字垂直居中；移动端断点样式保持一致。

**修改 `frontend/src/pages/DashboardPage.tsx`**
- 概览课表的 `ScheduleGrid` 去掉 `compact`，展示完整 12 节；确认卡片内 `grid-scroll` 可横向/纵向滚动，不破坏概览布局。

**桌面（P0）`desktop/src/main.ts`**
- `bootstrap` 启动服务并创建托盘后，默认调用 `openWebUi()` 用系统浏览器打开本机 WebUI；第二实例触发时也调用 `openWebUi()`（在首实例内响应 `second-instance`）；打开失败只记录日志，不影响托盘。

### 课程位置筛选（P0）

**修改 `frontend/src/components/FilterBar.tsx`**
- `FilterValues` 增加 `slots: SlotSelection[]`（`{ weekday, period }`），默认 `[]`；筛选行增加「按课程位置」按钮与已选位置数徽标，点击打开弹窗；重置筛选同时清空 slots。

**创建 `frontend/src/components/SlotPicker.tsx`**
- 弹窗内 7×12 网格（周一至周日 × 1–12 节，显示节次时间），单元格可点击切换；支持 pointer 拖动连续选择/取消；已选课程（真实课表）块叠加显示并标注「已选」，点击已选课程块可选中其占用的所有格子；底部显示已选数量、「清除」「应用筛选」。
- 键盘可访问（Tab 聚焦、Enter/Space 切换）、Esc 关闭、焦点归还；样式复用现有 modal / 设计 token，新增样式写入 `pages.css`。

**修改 `server/src/routers/courses.ts` 与 `frontend/src/pages/CoursesPage.tsx`（选中概率，P0）**
- 服务端 `selectionProbability` 与前端 `calcProbability` 统一改为 `remaining / enrolled`：`capacity <= 0` 仍返回 0；`selection_mode` 含「直选」仍按 `remaining > 0 ? 1 : 0`；`enrolled <= 0` 直接返回 1（用户明确：已选人数为 0 视为 100%）；其余 `clamp(remaining / enrolled, 0, 1)`，保证无 NaN/Infinity。
- 前端全量缓存与旧 API 分页两条路径都使用同一公式；概率排序、概率区间筛选与展示百分比语义不变。
- 「刷新人数」成功后：用实时 `enrolled` 更新 `fullState`、`queryClient.setQueryData(['fullCachedCourses', mode])` 与当前列表，并调用既有 `PATCH /api/courses/cache/enrollments` 持久化到后端缓存；概率随数据更新立即重算。刷新失败保持原数据并提示。

**修改 `frontend/src/pages/CoursesPage.tsx`**
- `filterAllCourses` 增加位置过滤：把课程 `time_slots` 展开为全部 `(weekday, period)`，当 `slots` 非空时，课程全部占用格子都必须命中选中集合；与其他筛选、隐藏冲突、隐藏满员叠加。页头/筛选栏显示当前位置筛选摘要。

### Agent（P0）

**修改 `server/src/models/schemas.ts`**
- `courseQuerySchema` 增加 `slots: z.array(z.object({ weekday: 1–7, period: 1–12 })).default([])`。

**修改 `server/src/plans/tools.ts`**
- `matchesQuery` 实现 slots 语义：课程每个 time_slot 覆盖的每个节次都必须在选中集合内；`weekdays`、`period_from/to` 语义不变，可与 slots 叠加。

**修改 `server/src/ai/agent.ts`**
- `search_courses` 工具参数增加 `slots`，描述明确「课程所有上课时间都必须落在这些格子内」；工具白名单自检不变。

### 测试（P0）

- `server/tests/credentials.store.test.ts`、`server/tests/routers.credentials.test.ts`：加密落盘（文件不含明文）、列表不返回密码、resolve、去重/排序、损坏隔离、非回环 403。
- `server/tests/dataDir.test.ts`：平台目录解析、旧目录迁移幂等、目标已存在不覆盖、EXDEV 回退、未知文件保留。
- `server/tests/routers.storage.test.ts`：路径返回、open/clear 仅回环、清空后目录重建、失败可读错误（mock spawn / fs）。
- `server/tests/routers.courses.test.ts`：概率公式用例（正常 enrolled、enrolled=0 返回 100%、容量 0、直选模式、余量大于已选时 clamp 到 1）。
- `server/tests/plans.tools.test.ts`（或既有测试文件）：slots 完全落在格内/跨越格外的边界用例。
- `server/tests/ai.agent.test.ts`：`search_courses` 接受 slots 并过滤正确、白名单仍无 select/grab。
- 前端以 `npm run build`、`npm run lint` 与手工冒烟为准。

### 将修改的文件

- `server/src/config.ts`、`server/src/proxy/session.ts`、`server/src/app.ts`、`server/src/index.ts`
- `server/src/models/schemas.ts`、`server/src/plans/tools.ts`、`server/src/ai/agent.ts`
- `server/src/routers/courses.ts`（选中概率公式）
- `frontend/src/api/client.ts`、`frontend/src/utils/credentialStore.ts`、`frontend/src/pages/LoginPage.tsx`、`frontend/src/pages/SettingsPage.tsx`、`frontend/src/pages/CoursesPage.tsx`、`frontend/src/pages/DashboardPage.tsx`
- `frontend/src/components/Layout.tsx`、`frontend/src/components/FilterBar.tsx`
- `frontend/src/styles/layout.css`、`frontend/src/styles/pages.css`
- `desktop/src/main.ts`
- `knowledge/架构.md`、`knowledge/模块设计.md`、`knowledge/规范.md`、相关 `summaries/`

### 将创建的文件

- `server/src/dataDir.ts`
- `server/src/credentials/store.ts`
- `server/src/routers/credentials.ts`
- `server/src/routers/storage.ts`
- `frontend/src/components/SlotPicker.tsx`
- `server/tests/credentials.store.test.ts`、`server/tests/routers.credentials.test.ts`、`server/tests/dataDir.test.ts`、`server/tests/routers.storage.test.ts`

### 将删除的文件

- 无。

## §4 约束与注意事项

- 不改变现有 API 字段、计划/评价/AI 数据格式与恒定课表只读守卫；新增字段均有默认值。
- 所有运行数据路径只从 `config.ts` 读取，禁止在其他文件硬编码目录；`SESSIONS_DIR` 是新环境变量，既有变量全部保留。
- 凭据 API 的回环校验基于 socket 地址（`request.ip`），不信任可伪造头；局域网开启时来自其他设备的请求返回 403。
- 清空数据只删除 `settings.dataDir` 下的条目，不删除目录外路径；不跟随符号链接到目录外。
- 前端位置筛选是纯客户端过滤，不新增教务请求；Agent 过滤在服务端本地完成，不改变 `searchCourses` 的教务查询参数。
- 概览去折叠只改 `compact` 传参，不修改 `ScheduleGrid` 的折叠能力（其他页面/预览仍可使用）。
- 顶栏修复只调整 `.nav-item` 布局，不改导航项与路由。
- Fernet 加密复用 `ai/crypto.ts`，不新增依赖；主密钥仍在统一数据目录。
- 数据迁移在服务启动早期执行，测试用临时目录与注入的旧路径，不触碰真实 home。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `server/src/config.ts` | 317 | +60/−20 | ~357 |
| `server/src/dataDir.ts` | 0 | +130 | 130 |
| `server/src/credentials/store.ts` | 0 | +150 | 150 |
| `server/src/routers/credentials.ts` | 0 | +110 | 110 |
| `server/src/routers/storage.ts` | 0 | +120 | 120 |
| `server/src/proxy/session.ts` | 496 | +4/−8 | ~492 |
| `server/src/app.ts` | 420 | +8 | ~428 |
| `server/src/index.ts` | ~100 | +5 | ~105 |
| `server/src/models/schemas.ts` | ~1000 | +12 | ~1012 |
| `server/src/plans/tools.ts` | 1045 | +25 | ~1070 |
| `server/src/ai/agent.ts` | 2481 | +15 | ~2496 |
| `frontend/src/api/client.ts` | ~1500 | +100 | ~1600 |
| `frontend/src/utils/credentialStore.ts` | 107 | +120/−80 | ~147 |
| `frontend/src/pages/LoginPage.tsx` | 445 | +70/−40 | ~475 |
| `frontend/src/pages/SettingsPage.tsx` | 1007 | +180 | ~1187 |
| `frontend/src/pages/CoursesPage.tsx` | 1871 | +100/−15 | ~1956 |
| `server/src/routers/courses.ts` | ~650 | +20/−8 | ~662 |
| `frontend/src/pages/DashboardPage.tsx` | ~400 | +1/−1 | ~400 |
| `frontend/src/components/Layout.tsx` | 172 | +3/−3 | 172 |
| `frontend/src/components/FilterBar.tsx` | 299 | +50 | ~349 |
| `frontend/src/components/SlotPicker.tsx` | 0 | +240 | 240 |
| `frontend/src/styles/layout.css` | ~300 | +3 | ~303 |
| `frontend/src/styles/pages.css` | ~2200 | +140 | ~2340 |
| `desktop/src/main.ts` | 236 | +10 | ~246 |
| 测试 4 个新文件 | 0 | +550 | 550 |

合计：约 1900 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 迁移与凭据写入必须原子、幂等、可重入；并发保存同一凭据用锁串行化；损坏文件隔离而非覆盖。
- 凭据列表/保存/删除响应绝不包含密码或密文；`resolve` 单账号返回密码，前端仅在填充表单时使用，不写入 state 之外的持久层。
- 清空数据与打开目录的错误信息可读（中文），不暴露内部堆栈；清空后前端提示重启。
- 恒定课表请求修复后，所有既有带 body 的 JSON 请求保持 `Content-Type` 与 body 不变；空 body 请求不再触发 Fastify 解析错误。
- 位置筛选的性能为 O(课程数 × 节数)，在全量缓存（数千门）下保持流畅；弹窗交互不阻塞渲染。
- 选中概率公式必须容错：`enrolled` 缺失/为 0 时直接返回 100%；结果永远在 0–1、无 NaN/Infinity；前端展示与其他使用该字段的组件（课程卡、详情抽屉、AI 工具）口径一致。
- 刷新人数属于用户主动操作：单门失败不影响其他课程，更新后必须同步内存与后端缓存，避免「点刷新但概率不变」。
- SlotPicker 的已选课程叠加与格子选择在桌面/移动端均可用，样式与现有 modal、课程卡、设计 token 一致。
- 顶栏胶囊在 64px 顶栏与 58px 移动端断点下均垂直居中。

## §7 疑问

所有疑问已在方案打磨阶段与用户确认：

1. 数据目录采用平台标准目录（Linux XDG data、macOS Application Support、Windows APPDATA），旧数据自动迁移。
2. 账号密码使用 Fernet 加密落盘，凭据 API 仅回环可访问。
3. 位置筛选语义为「课程所有上课时间完全落在所选格子内」。
4. 清空本地数据清空整个统一数据目录，需二次确认。
5. 概览课表不折叠；打开应用后默认打开 WebUI。

无遗留模糊点。

## §8 测试流程

1. 单元/路由测试：`cd 选课工具/server && npm test`，全部使用系统临时目录与 mock，禁止联网与真实凭据。
2. 类型与构建：`npm run typecheck`（或 `tsc --noEmit`）、前端 `npm run build`、`npm run lint`、桌面构建。
3. 数据目录隔离冒烟：设置 `SCU_DATA_DIR` 到临时目录，准备旧 `~/.config`/`~/.cache` 结构的 fixture 目录（通过可注入旧路径），验证迁移前后文件一致、幂等。
4. 恒定课表冒烟：用 mock 教务已选课程或真实登录后点击「建立恒定课表」，确认不再出现 `Body cannot be empty`，建立后课程数与教务一致；同步与临时清理端点也验证无空 body 错误。
5. 凭据冒烟：登录页保存账号后检查磁盘文件无明文密码；刷新/换浏览器后可读取账号列表并填充；局域网地址访问 `/api/credentials` 返回 403。
6. 设置页：打开数据目录、清空数据（临时目录）后目录重建、提示重启。
7. UI 冒烟：顶栏胶囊垂直居中；概览课表 12 节不折叠；位置筛选弹窗点击/拖动选择、已选课程标注、筛选结果全部落在格子内；Agent 使用 slots 过滤结果与前端一致。
8. 概率冒烟：未刷新人数（enrolled=0）时概率显示 100%；点击「刷新人数」后概率 = 课余量 ÷ 实时已选人数（如已选 55、余量 17 → ≈31%），刷新页面后仍保留；课程卡、详情抽屉、概率排序与区间筛选一致。
9. 打开教务处：登录后点击按钮打开同源 `/student/index`，不要求重新登录。
10. 残留检查：`git status` 只含本任务文件；临时目录清理；无真实用户数据写入仓库。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 新路由测试、config/迁移测试全绿；凭据文件无明文；`tsc --noEmit` 通过 | 回到 s1 修复 |
| s2 | 登录页凭据走 API、旧 localStorage 迁移成功；设置页数据面板可用；桌面默认打开 WebUI；打开教务同源 | 回到 s2 修复 |
| s3 | 恒定课表建立成功、无空 body 错误；顶栏居中；概览不折叠 | 回到 s3 修复 |
| s4 | 位置筛选弹窗交互与过滤正确，构建/lint 通过 | 回到 s4 修复 |
| s5 | Agent slots 过滤与前端一致，工具测试通过 | 回到 s5 修复 |
| s6 | 全量测试、构建、lint、typecheck 通过；知识库与摘要同步；report 完成 | 修复后重跑 |

## §9 提交约束

代码变更、摘要更新、被依赖关系修复、交接记录必须捆绑在同一提交内。由最后的 sub_repo 门禁统一提交，不手工 commit。

## §10 实施者打勾 checklist

- [ ] §3 服务端：config 平台目录、session 目录、dataDir 迁移、凭据 store/route、storage route、app 注册
- [ ] §3 前端：credentialStore 重写、LoginPage 异步化、SettingsPage 本地数据页签、client 空 body 修复与新增封装
- [ ] §3 桌面：默认打开 WebUI；Layout 打开教务处同源
- [ ] §3 样式/布局：`.nav-item` inline-flex；概览去 compact
- [ ] §3 位置筛选：FilterBar slots、SlotPicker、CoursesPage 过滤
- [ ] §3 选中概率：前后端 `remaining / enrolled`（enrolled=0 视为 100%）、刷新人数同步缓存
- [ ] §3 Agent：courseQuerySchema slots、matchesQuery、search_courses 工具描述
- [ ] §3 测试：凭据、迁移、存储路由、位置筛选、Agent
- [ ] §4 约束逐条核对（回环、原子写、不丢旧数据、不改既有语义）
- [ ] §8 全部验证通过并记录
