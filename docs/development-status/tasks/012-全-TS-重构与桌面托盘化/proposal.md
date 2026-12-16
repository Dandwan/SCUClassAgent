# 012 — 全 TypeScript 重构与桌面托盘化

## §1 概述

把 `选课工具` 的后端从 Python / FastAPI 全量等价迁移为 TypeScript / Node 22 / Fastify，前端 React 页面与交互保持不变；新增 Electron 主进程承载服务与系统托盘常驻（右键菜单「打开 WebUI」用系统默认浏览器打开、「退出」关闭服务），产出可在 Windows / macOS / Linux 打包的应用。迁移后仓库不再含 Python：计划、教师评价库、AI 供应商配置、Fernet 主密钥与密文等既有用户数据保持原路径、原格式、可继续使用；旧 `sessions/*.pkl` 登录态不迁移（用户已确认升级后重新登录一次）。除新增「允许局域网访问」开关外，前端 UI 与全部功能保持不变。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 这是等价迁移，不是重设计。全部 HTTP API（约 60 个端点）、响应 JSON 字段、HTTP 状态码、SSE 事件名与字段、错误文案的可读语义必须与 Python 版一致；前端不改代码即能用是验收底线（前端唯一的代码改动是设置页「局域网访问」开关）。
- ⚠️ 用户数据格式零变更：`~/.cache/scu-course-tool/plans/<sha256(client_id)[:32]>.json`、`~/.config/scu-course-tool/ai_providers.json`、`ai_master.key`、`ratings/` 下的 manifest 与三个 jsonl，字段名、文件命名、目录位置、原子写方式全部对齐。不得为了「现代化」顺手改数据结构、迁移或重写用户文件。
- ⚠️ Fernet 必须双向兼容：TS 要能解密 Python `cryptography.fernet` 生成的既有密文，Python 也要能解密 TS 生成的新密文（迁移期用 fixture 交叉验证）。否则用户已配置的 API Key 全部失效。
- ⚠️ 旧登录态 `.pkl` 不读取：新服务使用新的 JSON 会话文件，但**不得删除或改写旧 `.pkl` 文件**；升级后用户重新登录一次即可。
- ⚠️ 旧 Python 后端必须保留到双跑比对通过之后再删除。任何阶段都不得提前删除 `backend/`、`start.sh`、`scripts/`。
- ⚠️ Node 单线程：1000 次蒙特卡洛分析不得同步阻塞事件循环（会拖慢抢课轮询、SSE 心跳与其它请求）。分析实现必须分片让出事件循环或放入 worker，且保持输出语义一致。
- ⚠️ Electron 主进程即 Node 服务宿主：不得引入需要 node-gyp 编译的原生模块，否则打包与跨平台分发成本剧增；所有运行数据只能写用户 cache/config 目录，不能写安装目录。
- ⚠️ 透明代理与内置前端共存：`/`、`/login`、`/courses`、`/schedule`、`/plans`、`/ratings`、`/settings`、`/assets/*`、`/favicon.svg`、`/icons.svg` 由内置静态资源处理，其余非 `/api` 路径继续透明转发到教务系统；顺序或前缀判断错误会破坏登录页与教务资源加载。

## §2 触发停下报告的红线

- 任一 API 路径、方法、查询参数、响应字段、状态码或 SSE 事件与 Python 版不一致（以双跑比对与端点清单为准），立即停下报告。
- 任何旧用户数据文件（plans / ratings / ai_providers.json / ai_master.key）被删除、覆盖、改写或需要用户手动迁移才能继续使用，立即停下报告。
- Fernet 互操作测试失败（含既有密文解密失败，或 Python 无法解密 TS 新密文），立即停下报告。
- 前端出现除「局域网访问」开关之外的视觉、交互、路由或请求行为变化；或前端 API 封装字段被改名，立即停下报告。
- 在双跑比对通过前删除 Python 后端、`start.sh` 或 `scripts/`，立即停下报告。
- 引入需要本地编译的原生 Node 模块，或把运行数据写入安装目录 / 项目目录，立即停下报告。
- 分析、抢课或 AI SSE 请求导致事件循环阻塞（健康检查或其他请求显著变慢），或出现未捕获拒绝导致进程退出，立即停下报告。
- 测试、`npm run build`、`npm run lint`（前端）或 `tsc --noEmit` 失败且未修复，不得进入下一阶段。
- 实际代码量偏离 §5 估算 30% 及以上时，逐文件核对并停下报告。

## §3 文件变更指导

优先级 P0 必须完成，P1 同阶段内完成。实施严格按 route.toml 阶段推进。**每个阶段都必须为新增/修改的源文件写摘要，并更新至少一份 `knowledge/` 稳定知识文档**（`docs_up_to_date` 门禁按变更集自动判定；新文件摘要放 `docs/development-status/summaries/选课工具/server/...` 等对应路径）。

### 最终目录形态

```text
选课工具/
├── package.json                 # npm workspaces: frontend / server / desktop，统一脚本
├── tsconfig.base.json
├── frontend/                    # 现有 React 19 + Vite，仅 SettingsPage 增局域网开关
├── server/                      # 原 backend/ 的 TypeScript 移植
│   ├── package.json  tsconfig.json  vitest.config.ts
│   ├── src/
│   │   ├── config.ts  app.ts  index.ts  logger.ts
│   │   ├── models/schemas.ts
│   │   ├── lib/{json,lock,hash,sse,text,http,cookies,errors}.ts
│   │   ├── proxy/{session,forwarder,rewriter,handler}.ts
│   │   ├── scraper/{courses,schedule}.ts
│   │   ├── cache/cacheManager.ts
│   │   ├── plans/{store,analysis,metrics,optimizer,series,weeks,eligibility,courseResolver,tools}.ts
│   │   ├── ratings/{loader,normalize,matcher,store}.ts
│   │   ├── ai/{crypto,providers,prompt,agent}.ts
│   │   └── routers/{proxy,courses,schedule,debugSelect,grab,plans,ratings,ai}.ts
│   └── tests/                   # 按模块分目录的 Vitest 测试与 fixtures
├── desktop/
│   ├── package.json  tsconfig.json  electron-builder.yml
│   ├── src/main.ts              # 单实例、托盘、启动/关闭 server、打开浏览器
│   └── assets/                  # 托盘与安装包图标（由现有 favicon.svg 派生）
└── README.md
```

### 将创建的文件

- 根 `package.json`、`tsconfig.base.json`：workspaces 与 `dev` / `build` / `test` / `dist` 脚本。
- `server/` 全部 TS 源码与测试（见 §3 各模块与 route.toml 阶段拆分）。
- `desktop/`：Electron 主进程、托盘逻辑、electron-builder 配置与图标。
- `server/src/lib/*`：原子 JSON 读写、按 key 异步锁、sha256/md5、SSE 编解码、字符集解码（UTF-8 优先，保留 GB18030 回退能力）、undici Agent（仅教务域名放宽 TLS 校验并关闭自动重定向）、统一响应封装与错误类型。
- `server/src/models/schemas.ts`：用 zod 对齐 `backend/models/schemas.py` 全部模型、默认值、可选字段与校验规则；导出类型供各模块复用。
- 新增测试 fixtures：Python 计划的旧格式 JSON 样本、Fernet 密文样本、评价库 manifest/jsonl 样本、教务 HTML/JSON 解析样本（脱敏）。

### 将修改的文件

- `frontend/src/api/client.ts`（P0）：新增局域网设置的类型与 `GET/PUT /api/settings/network` 调用，保持既有函数签名与 401 语义不变。
- `frontend/src/pages/SettingsPage.tsx`（P0）：新增「允许局域网访问」开关（默认关闭），复用现有样式与控件；提示需刷新/重新连接；不改其它设置项与布局。
- `frontend/vite.config.ts`：不改；开发态仍代理 `/api` 到 8000。
- 根 `.gitignore`（选课工具）与根仓库 `.gitignore`：移除 Python 专用规则，加入 `server/dist`、`desktop/dist`、`server/node_modules` 等。
- `选课工具/README.md`、`选课工具/CLAUDE.md`、`docs/development-status/` 下相关文档：技术栈、启动方式、打包方式、环境变量改为 TS/Electron 版本。
- `docs/development-status/knowledge/架构.md`、`模块设计.md`、`背景.md`、`规范.md`：按阶段持续更新。

### 将删除的文件（仅在最后阶段、双跑比对通过后）

- `选课工具/backend/**`（全部 Python 源码、测试、requirements、cache 运行数据目录残留）。
- `选课工具/start.sh`。
- `选课工具/scripts/watch_ds.py`、`test_watch_ds.py`、`alert.sh`（用户确认删除）。
- 双跑比对用的一次性 parity 脚本（若保留会依赖 Python 后端）。
- 文档与 README 中 conda / uvicorn / pip / Python 相关说明。

### 模块映射与实现要求（P0）

- **配置（`config.ts` ← `config.py`）**：逐项对齐所有环境变量、默认值、JSON 型环境变量解析、默认作息/压力权重/基本要求/系统提示词常量；新增 `HOST` 默认 `127.0.0.1`（原为 `0.0.0.0`，改为默认仅本机）、`PORT` 默认 `8000`、`COURSE_CACHE_DIR`（默认 `~/.cache/scu-course-tool/courses`，替代项目内 `backend/cache/data`）、`APP_SETTINGS_FILE`（默认 `~/.config/scu-course-tool/app.json`）。
- **会话与代理**：新会话 cookie 使用 Fastify Cookie 签名方案，session_id 用 `randomUUID()`；cookie 落盘改为 `~/.cache/scu-course-tool/sessions/<sha256(session_id)[:32]>.json`（0600），忽略且保留旧 `.pkl`；保留「启动时加载最新 cookie 并远程验证」「30 分钟闲置清理」「登录前清理旧 cookie」语义。httpx 的 `verify=False`、手动重定向、超时、连接错误映射用 undici Agent + `redirect: "manual"` 对齐。`encodePass` 双 MD5 规则、白名单域名、HTML URL 重写行为必须一致。
- **爬虫与缓存**：教务课程/课表接口解析逐字段对齐，HTML 解析用 cheerio；课程缓存 JSON 结构与 TTL 行为保持一致，缓存目录改到用户 cache；选课、批量选课、验证码、余量刷新端点保留。
- **计划**：`store.ts` 文件命名、client 哈希、JSON 字段、版本上限（50）、设置项、原子写、按 client 锁全部对齐；分析用可复现的固定种子 PRNG（语义一致即可，数值不要求与 Python 逐位相同），并按迭代分片 `await new Promise(setImmediate)` 让出事件循环；优化器为确定性算法，输出结构与取舍规则对齐。
- **教师评价库**：manifest + 三个 jsonl 的 schema/sha256/行数校验、zip 导入的四文件白名单与路径穿越防护、失败回滚、启停/删除、搜索/详情/resolve/resolve-batch 的未启用语义全部对齐；zip 用纯 JS 库 `fflate` 读取。
- **AI**：Fernet 用 `node:crypto` 实现（AES-128-CBC + HMAC-SHA256 + base64url 时间戳），密钥文件权限与原子创建对齐 Python；供应商配置复用同一 JSON 文件与 client 哈希；Agent 保持 OpenAI 兼容 `/chat/completions` 原生 tools 流式协议、白名单自检（不含 select/grab）、`ask_user` 暂停与 409、工具结果 8000 字符裁剪、不设轮次与历史上限、上游错误映射（401/403/404/429/超时 → 502 可读错误）、SSE 事件 `start/delta/tool_call/tool_result/ask_user/done/error` 完全一致。
- **抢课**：轮询循环、最小间隔、停止/状态/列表/添加、验证码事件与取消语义对齐；定时器与取消用 `AbortController` 实现，退出时清理。
- **应用装配**：`app.ts` 统一注册 cookie、CORS（与 Python 配置一致）、全部路由、静态前端（SPA 前缀白名单 + `/assets`）与教务透明代理兜底、统一错误处理、`/api/health`；`index.ts` 提供独立启动（开发与 CLI），Electron 复用同一 `startServer()`。
- **桌面（新增）**：主进程请求单实例锁；启动 server（默认 127.0.0.1:8000，端口占用时顺序尝试后续端口）；托盘图标与右键菜单「打开 WebUI」（`shell.openExternal`，仅允许本机 http URL）与「退出」（关闭 server、销毁托盘、退出）；macOS 隐藏 Dock；Linux 托盘依赖 libayatana-appindicator，需在 README 标注。electron-builder 目标：Windows NSIS、macOS dmg/zip、Linux AppImage/deb。
- **局域网开关（新增，用户已确认）**：设置持久化到 `APP_SETTINGS_FILE`；`GET /api/settings/network` 返回 `{ lanAccess: boolean }`，`PUT` 校验并切换监听地址（`0.0.0.0` ⇄ `127.0.0.1`，同一端口重绑）；失败回滚并返回可读错误。前端设置页开关默认关闭并提示安全风险。

## §4 约束与注意事项

- 契约优先：不新增、不改名、不删除 API 字段；不改变错误响应结构与中文文案语义；不改变 localStorage 键与前端缓存逻辑。
- 前端保持不动：除 `api/client.ts` 与 `SettingsPage.tsx` 的局域网开关外，任何前端文件不得改动；不升级 React/Vite 依赖。
- 数据兼容：只读不写用户既有文件；不提供自动迁移；旧 `.pkl` 不读取、不删除；新文件使用 `.json` 扩展名。
- 依赖：`server` 使用 fastify、@fastify/cookie、@fastify/multipart、@fastify/static、zod、cheerio、undici、fflate；开发依赖 typescript、tsx、vitest、@types/node；`desktop` 使用 electron 与 electron-builder。不得引入原生模块（node-gyp）。
- 网络安全：默认只监听 `127.0.0.1`；仅对教务白名单域名放宽 TLS 校验；日志不输出 Cookie、密码、API Key、密文；CORS 白名单与旧版一致。
- 并发：按 client 的 store 写入、评价库导入、会话管理器、Agent 会话均需异步互斥；重复回答 409；并发导入不产生半成品。
- 性能与资源：分析分片让出事件循环；抢课循环可取消；会话与缓存按时清理；Electron 常驻内存可控。
- 打包：macOS 产物必须在 macOS 上构建（electron-builder 限制），Linux 上可构建 Linux 产物，Windows NSIS 在 Linux 构建可能依赖 wine；只要求工程配置完备并提供脚本，不要求一次构建全平台。
- 不包含：开机自启、自动更新、代码签名、新功能（除局域网开关）。这些属于范围外，另行开任务。
- 测试环境：所有测试数据目录必须用系统临时目录，不写项目目录；不联网、不使用真实 API Key。

## §5 代码量估计

| 区域 | 原始 Python 行数 | 预计 TS 行数 |
|------|-----------------|-------------|
| 骨架 / config / schemas / lib | ~1,500 | ~1,700 |
| proxy + routers/proxy | ~1,360 | ~1,500 |
| scraper + cache + courses/schedule/debug 路由 | ~2,320 | ~2,600 |
| plans 数据层与纯算法 | ~2,300 | ~2,300 |
| plans 工具层 / 优化器 / 路由 | ~1,560 | ~1,600 |
| ratings 模块与路由 | ~1,480 | ~1,500 |
| ai（crypto/providers/prompt/agent/路由） | ~3,050 | ~3,200 |
| grab 路由 | ~680 | ~700 |
| 前端局域网开关 | 0 | +60 |
| desktop（主进程 + 配置） | 0 | +450 |
| 测试（移植 346 个用例 + 新基础设施测试） | ~6,900 | ~7,200 |

合计预计新增/迁移 TypeScript 约 27,000 行（含测试），删除 Python 约 21,000 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 契约：以 Python 端点的实际行为为准；双跑比对脚本覆盖可离线复现的端点（健康检查、计划 CRUD/分析/周序列/版本/设置、评价库导入与查询、AI 供应商 CRUD、课程缓存读取），对随机数值与时间戳字段做归一化后再比较。
- 数据：读取 Python 生成的 fixtures 做 round-trip；序列化结果除键顺序外与旧格式一致；原子写（临时文件 + rename）与权限（0600/0700）保持。
- 安全：Fernet 双向兼容并有 fixture 测试；路径穿越、域名白名单、CORS、Cookie 签名、日志脱敏逐项测试。
- 韧性：上游超时/断连/5xx、SSE 中途断开、端口占用、禁用局域网绑定失败、托盘退出时进行中的请求，均需可读错误与可恢复状态，不崩溃。
- 性能：分析 1000 次迭代期间事件循环保持可响应；会话/缓存清理定时器不泄漏；Electron 空闲内存可接受。
- 可维护性：模块边界与 Python 版一致（proxy / scraper / plans / ratings / ai / routers），避免「大一统 service」；纯函数与 IO 分离，便于测试。
- 可移植：不依赖 Linux 专有路径或命令；图标、托盘、数据目录三平台可用；Electron 打包资源路径用 `app.getAppPath()` 之类而非 cwd。

## §7 疑问

已通过方案打磨阶段与用户确认：

1. 桌面壳：Electron（主进程直接承载 TS 服务），不用 Tauri。
2. 「打开 WebUI」：系统默认浏览器打开本机地址，不做应用内窗口。
3. 目标平台：Windows、macOS、Linux。
4. 在途任务 011（课表分类/恒定课表/启动引导）不纳入本次重构，迁移完成后再在 TS 上实现。
5. 运行时与框架：Node 22 + Fastify + zod + cheerio + undici + Vitest（用户确认按推荐）。
6. 老数据：plans、评价库、AI 供应商配置、Fernet 密钥与密文无缝沿用；旧 `.pkl` 登录 cookie 不兼容，升级后重新登录一次。
7. 监听范围：默认仅 `127.0.0.1`，设置页提供「允许局域网访问」开关（默认关）。
8. 验证方式：迁移期 Python 与 TS 双跑比对，通过后再删除 Python。
9. `scripts/watch_ds.py` 等个人脚本删除。
10. 蒙特卡洛分析只要求语义/字段一致与固定种子可复现，不要求与 Python 逐位相同。

无遗留模糊点。

## §8 测试流程

所有后端测试使用 Vitest，数据目录用 `fs.mkdtemp(os.tmpdir())`，不写入项目目录；不联网、不使用真实密钥。

1. 移植测试：把 `backend/tests/` 的 19 个文件、346 个用例逐条迁移为 `server/tests/<模块>/*.test.ts`，断言口径不变（计划存储/版本/周序列/分析/指标/优化/资格、评价库加载/匹配/归一化/API、AI crypto/providers/prompt/agent）。相同用例必须全部通过。
2. 新基础设施测试：原子 JSON 写、按 key 锁、cookie jar 解析与过期、SSE 编解码、字符集解码、undici 超时/重定向映射、Fernet 与 Python fixture 的双向互操作、旧计划 JSON 读取。
3. 端点测试：用 Fastify `inject` 覆盖各路由的成功/401/404/409/422/502 行为；上游教务与 AI 上游用本地 mock server 或注入的 fetch/dispatcher 模拟，不使用真实网络。
4. 解析夹具：为 scraper 准备脱敏 HTML/JSON 样本（登录页、课程列表、课表、选课结果），断言解析字段与 Python 版一致。
5. 前端：`npm run build` 与 `npm run lint` 必须通过；局域网开关不影响其它页面。
6. 双跑比对（最后阶段、删除 Python 之前）：以隔离的数据目录与同一 `X-Client-Id` 同时启动 Python 后端与 TS 后端，逐端点比较归一化 JSON；Fernet 交叉加解密；任一差异先修复再继续。
7. Electron：`npm run build` 产出 server 与前端静态资源；在可用桌面环境手工验证托盘菜单、打开浏览器、退出清理、端口占用处理；无法自动化的 GUI 行为在报告中列明。
8. 残留检查：`git status` 只含任务文件；无测试临时目录、无用户数据、无本机绝对路径进入仓库。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 后 | 依赖安装、配置/schemas/lib 测试通过、`tsc --noEmit` 通过 | 修复后重跑，不进入 s2 |
| s2–s9 各阶段 | 本模块移植测试通过、摘要与知识文档已更新、`tsc --noEmit` 通过 | 修复后重跑，不进入下一阶段 |
| s10 后 | 全量 Vitest + 前端 build/lint + server 构建通过；Electron 能启动并显示托盘 | 修复后重跑 |
| s11 后 | 双跑比对全绿、全套测试全绿、Python 删除后仍可 `npm run build`、手工验收清单完成 | 不提交 |

## §9 提交约束

代码变更、摘要更新、被依赖关系修复与交接记录必须捆绑在同一提交内；不手工 commit，由最后阶段 `sub_repo` 门禁统一提交（路径填 `.`）。

## §10 实施者打勾 checklist

- [ ] §3 根工作区、server/desktop 骨架与全部依赖安装完成，无原生模块
- [ ] §3 config 全部环境变量与默认值对齐，监听默认 127.0.0.1
- [ ] §3 schemas 与 Python 模型逐字段对齐，请求/响应类型可供前端契约复用
- [ ] §3 proxy：会话、cookie JSON 落盘、启动校验、HTML 重写、登录/提交/浏览端点一致
- [ ] §3 scraper/cache/courses/schedule：解析字段一致，缓存目录移出项目
- [ ] §3 plans：文件格式、client 哈希、版本、设置、分析（可复现且不阻塞）、优化、路由一致
- [ ] §3 ratings：导入校验/回滚、搜索/详情/resolve、未启用语义一致
- [ ] §3 ai：Fernet 双向兼容、providers 文件兼容、提示词一致、Agent 事件与工具白名单一致
- [ ] §3 grab 与调试端点保留，取消/轮询/验证码语义一致
- [ ] §3 app 装配：静态前端 + SPA 白名单 + 教务透明代理 + 404/错误处理顺序正确
- [ ] §3 desktop：托盘、单实例、默认浏览器、退出清理、三平台打包配置
- [ ] §3 设置页局域网开关默认关闭，监听切换可回滚
- [ ] §4 旧数据零改写；旧 .pkl 不读不删
- [ ] §8 346 个移植用例与新增测试全绿；双跑比对全绿
- [ ] §8 Python 删除后构建、测试、文档与 .gitignore 收尾完成
- [ ] 文档与摘要已更新，README 无 Python/conda/uvicorn 残留
