# 011 — 课表分类、恒定课表与启动引导 实现报告

## 范围与实现路径

任务 011 最初按 Python 后端规划，但任务 012 已完成全量 TypeScript 化并把 011 排除；本任务实际实现于 `选课工具/server/`（Node 22 + Fastify + zod + Vitest）与 `选课工具/frontend/`（React 19 + Vite + @tanstack/react-query）。提案与路线已在实现前更新为 TS 路径。

## s1–s6 交付摘要

| 阶段 | 交付 | 主要文件 |
|------|------|----------|
| s1 | 三类课表、旧 JSON 兼容、恒定单例、新建方案复制恒定课程、恒定标记、临时清理、只减不增移除、类型修改 | `server/src/models/schemas.ts`、`server/src/plans/store.ts`、新增 `server/src/plans/constant.ts`、`server/tests/{plans.store,plans.constant}.test.ts` |
| s2 | 恒定课表 API、临时清理/类型修改、启动状态接口、AI 恒定只读守卫、新增 Agent 工具与提示词 | `server/src/routers/plans.ts`、新增 `server/src/routers/intro.ts`、`server/src/lib/clientId.ts`、`server/src/plans/tools.ts`、`server/src/ai/{agent,prompt}.ts`、`server/src/app.ts` 及测试 |
| s3 | 前端计划类型、恒定摘要/状态/建立/忽略/同步/清理/类型修改接口与 hooks，mutation 统一失效 | `frontend/src/api/client.ts`、`frontend/src/hooks/usePlans.ts` |
| s4 | 双轴统计图自适应量程：1/2/5×10^n 步长、两轴独立、空/单点/全等/全 0 稳定跨度、概率 0–100% | `frontend/src/pages/PlansPage.tsx`、`frontend/src/styles/pages.css` |
| s5 | 启动弹窗与零依赖安全 Markdown；每后端进程、每 client 只弹一次 | 新增 `frontend/src/utils/markdown.tsx`、`components/IntroModal.tsx`、`hooks/useIntro.ts`、`styles/intro.css`；`App.tsx`、`main.tsx`、`api/client.ts` |
| s6 | 恒定置顶区、两类询问、临时清理二次确认、临时⇄候选切换、新建方案带入恒定课程、恒定标签 | `frontend/src/pages/PlansPage.tsx`、`frontend/src/styles/pages.css` |

## s7 命令结果（均实际执行）

| 命令 | 退出码 | 结果 |
|------|--------|------|
| `npm test --workspace server` | 0 | 43 文件、606 用例全部通过 |
| `npm run typecheck --workspace server` | 0 | `tsc --noEmit` 通过 |
| `npm run build --workspace frontend` | 0 | `tsc -b && vite build` 通过，106 模块 |
| `npm run lint --workspace frontend` | 0 | 0 error、17 个既有 warning |
| `omd summary check --sub 选课工具` | 0 | 问题：（无） |

## 接口 / 服务冒烟

以临时目录启动 `npm run dev:server`，curl 验证：

- `/api/health` → `{"status":"ok"}`。
- `/api/intro/status`：同 client 首次 `show=true`、第二次 `false`；不同 client 各自首次；签名 `sid` cookie 回退同样生效；重启服务端后恢复 `show=true`。
- 未登录 `/api/plans/constant/status` → 200，`schedule_available=false`、`needs_bootstrap=false`，不 401/500。
- 未登录 `from-schedule` / `sync` → 401，可读中文错误。
- 创建方案默认 `kind=candidate`；设为 `temporary` 成功；设为 `constant` 被 zod 以 422 拒绝；`cleanup-temporary` 只删除临时方案。
- 旧格式计划（无 `kind`/`constant`、带 `prefab=true`）可打开：`kind=candidate`、`constant=false`、`prefab` 保留。
- `GET /` 返回 SPA HTML。

冒烟结束后已停止本次启动的服务进程，并清理全部临时目录。

## 浏览器 / 视觉检查（未执行，需用户验证）

当前环境无浏览器自动化/图形界面工具，以下未完成且不伪造结果：启动弹窗视觉与 Markdown、免责声明、确认按钮、焦点与移动端滚动；恒定置顶区与 1440/1024/390 布局；两类询问与忽略；临时清理二次确认与不误删；临时⇄候选切换；新建方案带入恒定课程；统计图实际刻度与响应式；AI 侧栏恒定写操作端到端拒绝。

服务端语义已有自动化覆盖：`plans.constant.test.ts`、`routers.plans.test.ts`、`plans.tools.test.ts`、`ai.agent.test.ts` 覆盖恒定建立/同步/清理、类型修改、旧数据兼容，以及 AI 各写路径对恒定课表/课程的拒绝。

## 文档与摘要

- 四份稳定知识已包含三类课表、恒定生命周期、AI 服务层只读边界、会话语义、自适应图表口径。
- 全部改动源码与测试均有对应摘要；新增摘要覆盖 `constant.ts`、`intro.ts`、`clientId.ts`、`IntroModal.tsx`、`useIntro.ts`、`markdown.tsx`、`intro.css` 及两个新测试。
- 一批 `summaries/**` 改动来自 012 迁移后的合法同步（反向依赖旧路径修正），未回退。

## 残留与 git status

- 工作区改动仅含本任务源码/测试、知识库、摘要、任务 011 文档及合法的 012 摘要同步。
- 无测试临时目录、用户数据、本机绝对路径或临时脚本残留；冒烟数据全部在系统临时目录并已清理。
- 未手工 commit、未提交门禁答案；由 `sub_repo` 门禁统一提交，范围填 `.`。
- `docs_up_to_date` 可能仍把 012 已删除的 Python `backend/**`、`scripts/*` 判为缺摘要；这些源码已不存在，未补摘要，由调度方按既有豁免口径处理。

## 风险与遗留

- 无真实教务登录，恒定建立/同步仅 mock 与未登录降级验证。
- 无浏览器自动化，视觉与交互项需用户验收。
- 前端无单测框架，统计图自适应只做静态检查。
- AI 侧栏恒定只读由服务端测试保证，未在真实上游与浏览器端到端复验。
- 旧计划大规模/异常文件沿用既有 `.corrupt-<ts>` 与版本上限逻辑，未额外压测。

## 结论

s1–s6 交付完整，s7 四项命令全部通过，关键接口与旧数据兼容冒烟通过；文档与摘要已同步。除依赖真实教务、真实 AI 上游与图形界面的手工验收项外，未发现阻断提交的业务缺陷。
