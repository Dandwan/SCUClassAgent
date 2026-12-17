# 015 — 修复「打开教务处」404

## §1 概述

顶栏「打开教务处」在登录后打开教务 `/student/index`，该路径在登录态返回 404。将入口改为教务真实的选课主页 `/student/courseSelect/selectCourse/index`（登录态 200，标题「选课」），并同步规范与摘要。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 该问题只在登录态出现；未登录时 `/student/index` 会重定向到登录页（200），因此不能只用未登录冒烟验证。
- ⚠️ 只能改前端入口路径，不得更换 host（必须保持同源以复用签名 `sid` 与教务 Cookie）。

## §2 触发停下报告的红线

- 若正确入口需要在服务端新增专用代理路由或改透明代理契约，立即停下报告（本任务只改前端路径）。
- 若无法用现有登录会话确认目标路径返回 200，停下报告而不是猜测。
- 代码量超过 30 行（除文档）时停下报告。

## §3 文件变更指导

### 将修改的文件

- P0 `选课工具/frontend/src/components/Layout.tsx`：`JW_PATH` 由 `/student/index` 改为 `/student/courseSelect/selectCourse/index`，注释说明原因。
- P1 `docs/development-status/knowledge/规范.md`：更新「打开教务处」约定。
- P1 `docs/development-status/summaries/选课工具/frontend/src/components/Layout.tsx.md`：更新入口路径与原因。
- P1 `docs/development-status/tasks/015-小修改/report.md`：记录根因、复现与验证。

### 将创建的文件

- 无。

### 将删除的文件

- 无。

## §4 约束与注意事项

- 保持同源 `/student/...`，不换成教务绝对地址或其它 host。
- 不改服务端透明代理与教务会话逻辑；不新增依赖。
- 登录态与未登录态都应可打开：未登录时教务会自行重定向到登录页。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| frontend/src/components/Layout.tsx | ~200 | +5 | ~205 |
| knowledge/规范.md、摘要、报告 | — | +40 | — |

合计：约 45 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 路径必须与教务实际入口一致（登录态 200）。
- 新窗口仍带 `noopener`，不改变按钮行为与无障碍标签。
- 文档与摘要同步，避免规范继续指向 404 路径。

## §7 疑问

无遗留模糊点：用户明确报告 404，根因已用真实登录会话复现并确认正确路径。

## §8 测试流程

1. 用真实登录会话直接请求教务 `/student/courseSelect/selectCourse/index`，断言 200 与「选课」标题；对照 `/student/index` 返回 404。
2. `cd 选课工具/frontend && npm run build && npm run lint`。
3. 检查 `git diff` 仅包含入口路径与文档。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| Q1 | 路径已改、构建通过、文档同步 | 停下报告根因或阻塞点 |

## §9 提交约束

入口修复、规范、摘要、报告捆绑在同一提交内。

## §10 实施者打勾 checklist

- [x] `JW_PATH` 改为 `/student/courseSelect/selectCourse/index`
- [x] 规范与 Layout 摘要更新
- [x] 报告记录根因与验证
- [x] 前端构建通过
