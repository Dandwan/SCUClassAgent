# 017 实现报告 — 刷新人数瞬间完成与名额显示

## 问题

点击「刷新人数」瞬间完成，概率与已选人数没有更新；课程卡仍显示「余量 / 容量」（如 50/50）。

## 根因

- 真实 HTTP POST 中 `request.raw.destroyed === true`（inject 测试中为 false）。
- 刷新循环第一行 `if (request.raw.destroyed) break;` 立即退出，一门课都没有查询，返回空 `updates`；前端随即 PATCH 空数组，所以缓存不变。
- 诊断日志证据：`requested=50, rawDestroyed=true, replyDestroyed=false, planCode=2026-2027-2-1`，随后 `updated=50`（改用 `reply.raw.destroyed` 后）。

## 修改

- `server/src/routers/courses.ts`：中断检测改用 `reply.raw.destroyed`；刷新完成记录 `{requested, updated, planCode}` 日志。
- `frontend/src/components/CourseCard.tsx`：名额显示改为 `余量 / 已选人数`，`enrolled` 缺失或为 0 时回退容量。
- `frontend/src/components/CourseDetailDrawer.tsx`：`DrawerCourse` 增加可选 `enrolled`，名额显示同口径。
- `knowledge/规范.md` 与相关摘要同步更新。

## 验证

- 本机 8004 真实点击两次：1.6 秒内完成，`updated=50`；缓存写入示例：`888005010A31/01=56`、`888007010A34/11=64`、`888005010A43/01=77`。
- `npx vitest run tests/routers.courses.test.ts`：28 个用例通过；`npm run typecheck` 通过。
- `npm run build` 与 `npm run lint`：通过，无新增错误。
- 未构建安装包。

## 关于人数刷新范围与 Agent（回答用户提问）

- 全量获取课程只拉课程列表，不刷新人数；列表接口不带实时已选人数。
- 「刷新人数」只刷新当前显示列表（筛选结果/当前页，默认每页 50 门），不是全部缓存课程。
- Agent 工具白名单中没有全量同步或刷新人数的工具，不能主动触发；它只能读取课程缓存/检索课程。
- 注意：重新抓取课程列表会重写缓存，列表中的 `enrolled` 为 0，会覆盖之前刷新的人数（仅重抓列表时发生）。
