# 012 — 实现报告

## 范围

把 `选课工具` 后端从 Python / FastAPI 迁移为 TypeScript / Node 22 / Fastify，新增 Electron 托盘壳，删除 Python 后端、`start.sh` 与个人监控脚本；前端除设置页「局域网访问」开关外保持不变。

## 变更的代码区域

- 新增 `选课工具/server/`：config、zod 契约、lib（json/lock/hash/sse/text/http/cookies）、proxy（会话/转发/重写/门面）、scraper、cache、plans（store/analysis/metrics/optimizer/series/weeks/eligibility/courseResolver/tools）、ratings、ai（crypto/providers/prompt/agent）、routers 与 `app.ts`/`index.ts`。
- 新增 `选课工具/desktop/`：Electron 主进程、托盘菜单、单实例、启停服务、三平台 electron-builder 配置与图标。
- 新增根 `选课工具/package.json`、`tsconfig.base.json`、`package-lock.json`。
- 前端仅改 `frontend/src/api/client.ts` 与 `pages/SettingsPage.tsx`（网络访问开关）。
- 删除 `选课工具/backend/`、`start.sh`、`scripts/watch_ds.py`、`test_watch_ds.py`、`alert.sh`，以及对应 55 份后端摘要与 `start.sh` 摘要。
- 更新 `README.md`、`CLAUDE.md`、`.gitignore` 与 `knowledge/{架构,模块设计,背景,规范}.md`。

## 验证

- `npm test`：41 个测试文件、567 个用例全部通过。
- `npm run typecheck`：server + desktop 通过。
- `npm run build`：server、frontend、desktop 全部构建成功。
- `npm run lint`（frontend）：通过（仅既有 warning）。
- `omd summary check --sub 选课工具`：无问题。
- 删除 Python 后独立启动冒烟：`/api/health` 200、`/` 返回前端 HTML、`/api/plans` 返回空列表、未知 `/api` 返回 JSON 404、SIGTERM 优雅关闭。
- 仓库内不再含项目 Python 源码（仅 `node_modules` 内第三方文件）；README/CLAUDE 无 conda/uvicorn/pip 启动说明。

## 双跑比对（删除 Python 前）

临时 parity 脚本（Node + 隔离临时目录，比对后删除）同时启动旧 Python 后端与 TS 后端，使用同一 `X-Client-Id` 与隔离的 plans / ratings / AI 数据目录，覆盖：

- `/api/health`、计划 CRUD/设置/详情/重命名/复制/删除/指标/分析/周序列/预检/版本/批量删除；
- 评价库 status/import（同一 zip fixture）/toggle/teachers/courses/detail/resolve/resolve-batch；
- `/api/ai/providers` 全套 CRUD 与启用；
- 课程缓存/filters/majors 的未登录响应；`/api/proxy/status`；
- Fernet 双向交叉验证。

结果：**47/47 通过，0 失败**。全年比对中仅存在随机 ID 差异（首次比对为 12 项，均为计划/版本/供应商的 32 位十六进制 ID），归一化后全部一致；分析数值按字段形状比对（PRNG 与 Python 不同，语义一致）。

## 测试结果

- **测试环境**：所有测试与双跑数据目录均在 `/tmp` 或系统临时目录，未写入项目目录。
- **用例执行**：

| 编号 | 场景 | 结果 | 备注 |
|------|------|------|------|
| 1 | server Vitest 全量 | 通过 | 41 文件 / 567 用例 |
| 2 | TypeScript 类型检查 | 通过 | server + desktop |
| 3 | server / frontend / desktop 构建 | 通过 | `npm run build` |
| 4 | 前端 lint | 通过 | 仅既有 warning |
| 5 | 旧新版双跑比对 | 通过 | 47/47 |
| 6 | Fernet 双向互操作 | 通过 | Python↔TypeScript |
| 7 | 删除 Python 后独立启动冒烟 | 通过 | health / 静态 / API 404 / 优雅关闭 |

- **不可修复的失败**：无。
- **项目残留检查**：已确认项目目录无测试临时数据、无用户数据、无本机绝对路径写入。

## 手工验收（未完成，需用户协助）

以下项目依赖真实教务登录或图形环境，本次自动流程无法完成，已在风险中列出：

- 真实教务登录、课程列表/筛选、我的课表、选课/抢课实际交互；
- 真实 AI 上游对话（测试仅使用脚本化假流）；
- Electron 托盘菜单、打开浏览器、退出清理、端口占用顺延（当前环境无 DISPLAY/Xvfb）；
- Windows / macOS 安装包实际打包与运行。

## 遇到的问题

- **Python 隔离 HOME 缺少依赖**：`cryptography` 安装在用户 `~/.local` site-packages，隔离 HOME 后不可见；通过临时 HOME 内符号链接用户 site-packages 解决，未修改系统环境。
- **s8 / s10 两次上游 API 安全策略误拦**：按用户指示重试，使用 `--takeover` 派发全新 agent 完成；代码与验证结果不受影响。
- **任务 011 的残留改动**：开始前将 `backend/models/schemas.py`、`backend/plans/store.py` 的未提交改动存入 `git stash`（`stash@{0}`），保证双跑基线为干净的 010 版本。

## 指导完成情况

- **已完成的指导项**：全部 11 个阶段的实现与门禁；双跑比对；Python 删除；文档与摘要更新；自动化验证。
- **未完全完成的指导项**：手工验收清单中的真实教务/真实上游/GUI/跨平台打包项（需要用户环境）。
- **超出指导的变更**：无。

## 综合评分

| 评分维度 | 分数 | 说明 |
|---------|------|------|
| 功能完整度 | 9/10 | 端点、数据与自动化验证完整；真实教务/上游未集成验证 |
| 架构一致性 | 9/10 | 模块与既有分层一一对应，无原生依赖 |
| 工程性 | 9/10 | strict + Vitest + 构建与打包配置齐全 |
| 可维护性 | 9/10 | 契约、库层、测试与文档清晰 |
| 指导遵循度 | 9/10 | 未提前删除 Python；仅约定范围内改前端 |
| 测试通过率 | 10/10 | 567/567 通过，双跑 47/47 |
| 综合评分 | 9/10 | |

## 待解决问题 / 风险

- cheerio 会规范化部分 HTML 结构，与 BeautifulSoup 不保证逐字节一致（URL/属性语义已测）。
- 蒙特卡洛分析使用自实现 PRNG，数值与旧版不逐位相同（已与用户确认语义一致即可）。
- 真实教务 HTML/接口、TLS 与 Cookie 行为仅由 mock 与双跑离线端点覆盖，需真实登录验证。
- Electron GUI 与 Windows/macOS 打包未实测；Linux 托盘依赖 `libayatana-appindicator`。
- `PATCH /api/courses/cache/enrollments` 保持旧版契约（缺 `enrolled` 时为 no-op），未做行为增强。
- AI 上游 `PATCH` 对显式 `null` 字段的校验与旧版略有差异（前端不会发送该形态）。

## 下一步

- 用户使用真实账号完成手工验收（登录、课程、课表、模拟课表、评价库、AI、抢课、托盘）。
- 在 macOS / Windows 上执行 `npm run dist` 验证安装包。
- 任务 011（课表分类/恒定课表/启动引导）可在当前 TS 基线上重新规划实现。
