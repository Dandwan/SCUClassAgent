# 003 — 登录凭据保存与自动填充

## §1 概述

为登录页增加「保存账号密码 + 下次自动填充」能力：登录成功后把当前账号密码写入浏览器 `localStorage`，再次打开登录页时自动填充最近一次成功登录的账号；支持保存多份账号，通过下拉框切换并自动填充，支持一键填充、逐条删除与清除全部。自动填充只写入表单字段，不代替用户提交登录（验证码仍需手填）。凭据以明文保存在本机浏览器，页面上给出风险提示。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **Shadow DOM 时序**：登录表单是异步拉取 HTML 后挂到 Shadow DOM 的，填充必须发生在 `status === 'ready'` 且 shadowRoot 已存在之后；过早填充会找不到 `input` 而静默失败。
- ⚠️ **明文存储风险**：按用户确认的方案使用 `localStorage` 明文保存密码。任何能执行同源脚本的攻击者都可读取；不得把密码写入日志、URL、React state 或除现有 `/api/proxy/submit` 之外的任何请求。
- ⚠️ **只保存成功登录的凭据**：仅在 `/api/proxy/submit` 返回 `success: true` 时保存；登录失败、网络异常、兜底新窗口登录都不能触发保存或覆盖原有凭据。
- ⚠️ **字段名依赖教务页面**：当前表单字段为 `j_username` / `j_password`（来源：`选课工具/docs/development-status/archive/handoff-updates/002-原生登录表单.md` 与 `backend/proxy/forwarder.py`）。实现需用 `name` 选择器加 `type` 兜底，避免教务页面微调后直接失效。

## §2 触发停下报告的红线

- 需要新增后端接口、修改 `/api/proxy/*` 契约或把凭据写到项目目录/服务端 → 停下报告，本任务明确限定为前端 `localStorage`。
- 实现过程中发现登录表单不是 `j_username` / `j_password`，且无法用 `input[type=password]` + 可见文本输入框可靠定位 → 停下报告，附实际字段结构。
- 为完成自动填充而修改教务登录页 HTML 重写规则、密码哈希流程或验证码流程 → 停下报告，超出本任务范围。
- 实际改动行数偏离 §5 估计 ≥30% 且无法用「注释/类型声明」解释 → 逐文件核对并停下报告。
- 测试需要真实教务账号密码且用户未提供 → 该项声明为遗留，不视为红线；不得猜测或使用他人凭据。

## §3 文件变更指导

按 P0 → P1 → P2 顺序实施。

### P0 · 新增凭据存储工具

新建 `选课工具/frontend/src/utils/credentialStore.ts`，只负责 `localStorage` 读写，不依赖 React，不涉及网络：

- 存储键：`scuclass.login.credentials.v1`。
- 存储结构：JSON 数组，每项 `{ username: string, password: string, lastUsedAt: number }`；按 `lastUsedAt` 降序读写。
- 导出类型：
  - `SavedCredentialMeta`：`{ username: string; lastUsedAt: number }`，用于 UI 列表，**不含密码**。
  - `SavedCredential`：`{ username: string; password: string; lastUsedAt: number }`，仅内部/填充时使用。
- 导出函数：
  - `listCredentialMetas(): SavedCredentialMeta[]` — 返回按最近使用降序的账号元信息，供下拉框与默认选中。
  - `getCredential(username: string): SavedCredential | null` — 按用户名取完整凭据，供填充时即时读取。
  - `upsertCredential(username: string, password: string): SavedCredentialMeta[]` — 登录成功后新增或更新该账号、把 `lastUsedAt` 置为当前时间，返回新的元信息列表。
  - `removeCredential(username: string): SavedCredentialMeta[]` — 删除单个账号并返回剩余列表。
  - `clearCredentials(): void` — 清空全部凭据。
- 健壮性：`JSON.parse` 失败、顶层不是数组、条目字段类型不对时，过滤非法条目并返回空/合法列表；读失败不得抛出到页面。`localStorage` 写入异常（隐私模式、配额）时静默降级，最多 `console.warn` 一条不含凭据内容的提示。
- 不在该模块打印任何 username/password 内容。

### P0 · 改造登录页

修改 `选课工具/frontend/src/pages/LoginPage.tsx`：

1. **状态初始化**：用 `useState` 惰性初始化读取 `listCredentialMetas()`；`selectedUsername` 默认取列表第一项（最近使用），无账号时为 `null`。React state 只保存元信息（用户名 + 最近使用时间），**不保存密码**。
2. **自动填充**：新增 `useEffect`，依赖 `status` 与 `selectedUsername`；当 `status === 'ready'` 且 `containerRef.current.shadowRoot` 存在时，通过 `getCredential(selectedUsername)` 取密码并填充。
3. **字段定位**（放在 LoginPage 私有 helper 中）：
   - 用户名：优先 `input[name="j_username"]`，兜底第一个 `type === 'text'` 或未声明 `type` 的输入框。
   - 密码：优先 `input[name="j_password"]`，兜底 `input[type="password"]`。
   - 找不到任一字段时不抛错，本次填充返回 `false`，由调用处显示提示。
4. **写入方式**：使用 `HTMLInputElement.prototype` 的 value setter（兜底 `input.value = value`）写入，随后分别派发冒泡的 `input` 与 `change` 事件，确保教务页面自带的校验/联动能感知新值。
5. **工具栏 UI**（放在 Shadow DOM 容器上方，沿用现有内联样式，不引入 UI 框架）：
   - 无已保存账号：显示一行浅色提示「登录成功后会自动保存账号密码到本机浏览器」。
   - 有已保存账号：显示「已保存账号」+ 下拉框（只显示用户名）+「一键填充」按钮 +「删除该账号」按钮 +「清除全部」按钮。
   - 下拉框 `value` 绑定 `selectedUsername`；切换账号时更新选中并触发自动填充（由第 2 步的 effect 完成）。
   - 「一键填充」：重新填充当前选中账号。
   - 「删除该账号」：删除当前选中账号；若仍有其他账号，自动选中最近使用的一项并填充；若已无账号，清空 Shadow DOM 中已填写的用户名与密码。
   - 「清除全部」：`window.confirm('确定清除全部已保存账号？')` 确认后清空 `localStorage`、清空表单字段并隐藏工具栏。确认框只是防误触，不改变用户确认的「清除全部」语义。
   - 工具栏下方常驻一行 12px 浅灰提示：「账号密码仅保存在本机浏览器，请勿在公用设备上使用。」
6. **登录成功后保存**：在现有 `handleSubmit` 的 `submitLogin(fields).then(result => ...)` 中，当 `result.success === true` 时：
   - 从 `fields` 中提取凭据：密码字段取键名小写包含 `password` 的第一项；用户名字段取键名小写包含 `username` 的第一项。任一为空或缺失则不保存，继续原有轮询流程。
   - 调用 `upsertCredential(username, password)`，同步更新 `accounts` 与 `selectedUsername`。
   - 保存发生在 `setStatus('waiting')` / `startPolling()` 之前或同批，不改变原有跳转时序。
   - 不保存 `j_captcha`、`tokenValue` 或表单中的其他字段。
7. **不改变**：登录提交仍走 `submitLogin(fields)` → `/api/proxy/submit`；轮询、超时、错误提示、兜底手动检测逻辑保持不变。

### P1 · 更新代码摘要

经 `omd edit` 通道更新/新增：

- `summaries/选课工具/frontend/src/pages/LoginPage.tsx.md`：补充凭据保存、多账号下拉、自动填充、删除/清除、只填不提交等行为，以及新增的私有 helper 与依赖关系。
- 新建 `summaries/选课工具/frontend/src/utils/credentialStore.ts.md`：记录模块职责、导出函数、存储键与数据结构、健壮性策略。

### P2 · 验证与报告

- 执行 §8 测试流程。
- 写 `tasks/003-登录凭据自动填充/report.md`：变更文件、行数、测试结果、遗留项（真实成功登录的端到端验证若受凭据限制则注明）。

### 将修改的文件

- `选课工具/frontend/src/pages/LoginPage.tsx`
- `docs/development-status/summaries/选课工具/frontend/src/pages/LoginPage.tsx.md`（经 omd）

### 将创建的文件

- `选课工具/frontend/src/utils/credentialStore.ts`
- `docs/development-status/summaries/选课工具/frontend/src/utils/credentialStore.ts.md`（经 omd）
- `tasks/003-登录凭据自动填充/report.md`（经 omd）

### 将删除的文件

无。

## §4 约束与注意事项

- **范围**：只改前端登录页与新增前端工具模块；后端、API 契约、教务代理、密码哈希、验证码逻辑一律不动。
- **安全**：
  - 密码不得进入 React state、组件 props、日志、错误提示、URL 或分析上报。
  - 除 `localStorage` 与现有 `/api/proxy/submit` 外，不把凭据发送到任何地方。
  - 页面上不提供「显示密码」功能；下拉框只展示用户名。
  - localStorage 是明文存储，这是用户明确选择的取舍；提示文案必须常驻可见。
- **兼容**：登录页在无 `localStorage`（被禁用/隐私模式）时应正常工作，只是不保存、不自动填充，不得白屏或阻断登录。
- **性能**：`listCredentialMetas()` 只在初始化、保存、删除后调用；填充时按用户名读取一次，不做轮询或监听 `storage` 事件。
- **并发**：同一浏览器多标签页各自维护内存状态；不要求跨标签页实时同步，最后写入者覆盖即可。不得引入锁或后端协调。
- **交互**：自动填充只写值，不触发提交；验证码字段不填充、不清空用户已输入的验证码。
- **样式**：沿用 LoginPage 现有内联样式与配色，不引入新依赖、不新增 CSS 文件。
- **文档通道**：摘要与报告只能经 `omd edit begin/commit` 写入；不得直接改 `docs/development-status/summaries/` 影子文件。
- **不手工提交**：实现提交由最后阶段 `sub_repo` 门禁执行；不执行 push/reset/checkout。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `frontend/src/utils/credentialStore.ts` | 0 | +100 ~ +130 | 100 ~ 130 |
| `frontend/src/pages/LoginPage.tsx` | 283 | +110 ~ +150 | 393 ~ 433 |
| `summaries/.../LoginPage.tsx.md` | 31 | +25 ~ +40 | 56 ~ 71 |
| `summaries/.../credentialStore.ts.md` | 0 | +25 ~ +35 | 25 ~ 35 |
| `tasks/003-.../report.md` | 0 | +40 ~ +60 | 40 ~ 60 |

合计源码净增约 **210 ~ 280 行**（不含文档）。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- **时序正确**：自动填充必须等待 Shadow DOM 就绪；在 `status` 非 `ready` 时不得访问 `shadowRoot`。
- **失败可降级**：localStorage 读写异常、字段定位失败、JSON 损坏都不能中断登录主流程。
- **最小暴露**：密码只在「填充」与「登录成功保存」两个瞬时路径中出现，不进入 state、不打印。
- **幂等**：同一账号重复登录只更新密码与 `lastUsedAt`，不产生重复条目。
- **可维护**：字段定位、值写入、凭据提取分别封装为 LoginPage 内的小函数，存储逻辑集中在 `credentialStore.ts`，页面只做编排。
- **类型严格**：满足现有 `tsconfig.app.json` 的 `noUnusedLocals`、`verbatimModuleSyntax`、`erasableSyntaxOnly` 等约束；类型导入使用 `import type`。

## §7 疑问

方案打磨阶段已与用户确认以下决策，无遗留模糊点：

- 保存时机：登录成功后自动保存（覆盖/更新该账号），无需勾选。
- 填充行为：只填充、不自动提交；验证码手工输入。
- 存储方式：浏览器 `localStorage` 明文 + 页面风险提示。
- 多账号：下拉框选择，切换账号自动填充，默认选中上次成功登录的账号。
- 清除：支持逐条删除与清除全部。
- 实现层默认决策（不改变上述语义）：清除全部加一次 `window.confirm` 防误触；只保存通过内联 Shadow DOM 表单成功登录的凭据，兜底新窗口登录不捕获（技术上无法取得输入值）。

## §8 测试流程

在项目内执行，默认不依赖真实教务登录：

| 用例 | 操作 | 通过标准 |
|------|------|---------|
| T1 类型与构建 | `cd 选课工具/frontend && npm run build` | `tsc -b` 无错误，Vite 构建成功 |
| T2 Lint | `cd 选课工具/frontend && npm run lint` | 0 error |
| T3 存储单测 | 用 Node 22 的 `--experimental-strip-types` 运行临时脚本（放 `/tmp`，不进仓库），注入 Map 版 `localStorage` mock，导入 `credentialStore.ts`，覆盖：新增、同账号更新、排序、单删、清空、损坏 JSON、写异常 | 所有断言通过；临时脚本执行后删除 |
| T4 静态安全检查 | `grep -rn "console\\.log\|console\\.warn" 选课工具/frontend/src/utils/credentialStore.ts 选课工具/frontend/src/pages/LoginPage.tsx`；人工检查网络调用 | 无凭据值进入日志；除 `/api/proxy/submit` 外无携带凭据的请求 |
| T5 降级路径 | 代码审查 + 可选浏览器：禁用 localStorage 或让字段定位返回 null | 登录流程仍可用，无未捕获异常 |
| T6 摘要同步 | `omd summary dump --sub 选课工具` 或检查权威摘要 | 两个摘要均能读出且内容与实现一致 |
| T7 浏览器端到端（有条件时） | 启动 `./start.sh`，在登录页 localStorage 预置测试凭据后刷新 | 自动填充用户名/密码；切换下拉框后填充对应账号；删除/清除后不再填充。真实教务不可达或需真实账号时，记录为遗留 |

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 实现 | T1、T2、T3、T4、T5 通过；源码与摘要已写入 | 修正类型/逻辑/摘要后重跑 |
| s2 收尾 | T6 通过；T7 有结果或已记录遗留；report.md 完成 | 补齐摘要或报告；仍失败则停下报告 |

## §9 提交约束

源码变更、两个代码摘要与实现报告必须捆绑在同一提交内，由 s2 的 `sub_repo` 门禁执行 `git add -A` 与 `git commit`（子仓库为项目根 `.`）。不提交 `.omd/` 运行时态、`node_modules/`、`dist/` 或任何测试临时脚本。

## §10 实施者打勾 checklist

- [ ] §3 P0 `credentialStore.ts` 已创建，导出与存储结构符合约定
- [ ] §3 P0 登录页初始化只保存账号元信息，密码未进入 state
- [ ] §3 P0 Shadow DOM 就绪后自动填充最近使用账号，切换下拉框会重新填充
- [ ] §3 P0 一键填充、逐条删除、清除全部可用；删除/清除后表单状态正确
- [ ] §3 P0 仅在登录成功后 upsert 凭据，未保存验证码/token 等字段
- [ ] §3 P1 两个摘要已经 omd 通道更新
- [ ] §4 无后端/契约/依赖变更，无凭据日志
- [ ] §8 T1–T6 已执行并记录，T7 有结果或遗留说明
- [ ] §9 报告完成，提交由 sub_repo 门禁触发
