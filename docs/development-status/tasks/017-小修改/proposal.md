# 017 — 修复刷新人数瞬间完成与名额显示

## §1 概述

「刷新人数」点击后瞬间完成且不更新任何课程；真实 HTTP 请求中 `request.raw.destroyed` 为 true，导致查询循环在第一门课前退出。同时把课程卡与详情的名额显示改为「余量 / 已选人数」。

### ⚠️ 本任务的核心风险与警告

- ⚠️ `request.raw.destroyed` 在真实 HTTP POST 中可能为 true（inject 测试中为 false），任何用请求流判断中断的循环都不能再使用它。
- ⚠️ 名额显示的第二个数字改为已选人数；`enrolled` 缺失或为 0 时必须回退容量，不能显示 0 造成误解。

## §2 触发停下报告的红线

- 若需要改刷新接口契约或 Agent 工具白名单，停下报告。
- 若前端构建或服务端测试无法通过，停下报告。

## §3 文件变更指导

### 将修改的文件

- P0 `选课工具/server/src/routers/courses.ts`：刷新人数循环的中断检测改为 `reply.raw.destroyed`；完成后记录 `requested/updated/planCode` 日志。
- P0 `选课工具/frontend/src/components/CourseCard.tsx`：名额显示为 `余量 / (enrolled>0 ? enrolled : capacity)`。
- P0 `选课工具/frontend/src/components/CourseDetailDrawer.tsx`：`DrawerCourse` 增加可选 `enrolled`，名额显示同口径。
- P1 摘要与 `knowledge/规范.md`：记录中断检测约束、刷新范围（仅当前显示列表）与显示口径。
- P1 `tasks/017-小修改/report.md`：记录根因、证据与验证。

### 将创建的文件

- 无。
### 将删除的文件

- 无。

## §4 约束与注意事项

- 不改刷新接口的请求/响应契约；不新增 Agent 工具。
- 全量课程抓取不刷新人数；「刷新人数」只刷新当前显示列表（筛选结果/当前页）。
- 不打包。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| server/src/routers/courses.ts | ~880 | +8 | ~888 |
| frontend/src/components/CourseCard.tsx | ~350 | +4 | ~354 |
| frontend/src/components/CourseDetailDrawer.tsx | ~250 | +6 | ~256 |
| 文档/摘要 | — | +40 | — |

合计：约 58 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 刷新循环必须能真正发出教务请求；50 门课应在数秒内完成并返回 50 条 updates。
- 日志不含 Cookie/敏感信息；仅记录数量与学期。
- 显示回退不得出现 `undefined` 或 0 误导。

## §7 疑问

无：用户已确认名额显示为「余量 / 已选人数」，未刷新时用容量回退。

## §8 测试流程

1. `cd 选课工具/server && npx vitest run tests/routers.courses.test.ts && npm run typecheck`。
2. 真实证据：本机 8004 点击刷新，日志出现 `refresh enrollments done` 且 `updated=50`；缓存写入示例 `888005010A31/01=56`、`888007010A34/11=64`、`888005010A43/01=77`。
3. `cd 选课工具/frontend && npm run build && npm run lint`。
4. 不构建安装包。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| Q1 | 循环修复、显示修改、测试与构建通过 | 停下报告 |
| Q2 | 摘要、规范与报告更新 | 停下报告 |

## §9 提交约束

代码、摘要、规范与报告捆绑在同一提交；不含构建产物。

## §10 实施者打勾 checklist

- [x] 中断检测改为 `reply.raw.destroyed`
- [x] 卡片与详情显示「余量 / 已选人数」
- [x] 真机刷新 updated=50，缓存写入正确
- [x] 测试、typecheck、前端 build/lint 通过
