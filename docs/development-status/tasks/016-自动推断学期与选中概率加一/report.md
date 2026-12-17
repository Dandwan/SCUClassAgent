# 016 实现报告 — 自动推断学期与选中概率加一

## 问题

1. 「刷新人数」在当前选课学期（`2026-2027-2-1`）与默认 `PLAN_CODE=2026-2027-1-1` 不一致时，`viewXkCount` 返回 0，课程卡概率错误显示 100%。
2. 概率口径需要改为 `余量 ÷（已选人数 + 1）`。

## 根因

- 进程内 `cachedPlanCode` 只在抓取课程列表时赋值；命中磁盘缓存不会恢复它，于是回退到过时的 `settings.planCode`。
- 课程缓存文件没有持久化学期，冷启动/缓存命中后无法得知当前学期。
- 概率公式使用 `remaining / enrolled`，`enrolled` 缺失时回退 `capacity - remaining`；对 50/50 课程回退为 0，导致 100%。

## 修改

- `server/src/cache/cacheManager.ts`：缓存条目新增可选 `planCode`；`set(mode, courses, planCode?)`；新增 `getPlanCode(mode)`（校验 version/TTL，缺失返回 null，不删除旧缓存）。
- `server/src/scraper/courses.ts`：导出 `setCachedPlanCode`；命中缓存时恢复内存学期；抓取后写回缓存；新增 `ensureCachedPlanCode`（进程级单飞：内存 → 各模式缓存 → 抓一次 free 列表推断；失败回退 `settings.planCode` 且不抛错）。
- `server/src/routers/courses.ts`：刷新人数前确保学期已推断；`selectionProbability` 改为 `clamp(remaining / (enrolled + 1), 0, 1)`。
- `server/src/plans/analysis.ts`：同口径，保留 forced/schedule/locked/required 与不可选优先级。
- `frontend/src/pages/CoursesPage.tsx`：`calcProbability` 同步为 `remaining / (enrolled + 1)`。
- 测试与摘要同步更新。

## 验证

- `cd 选课工具/server && npm test`：47 个测试文件、664 个用例全部通过；`npm run typecheck` 通过。
- `cd 选课工具/frontend && npm run build && npm run lint`：通过，无新增 lint 错误。
- 真实只读数据：`viewXkCount/2026-2027-2-1/888007010A34/11 = 63`；`2026-2027-1-1` 为 0。
- 已用当前源码重启本机 8004 测试服务，供人工验证刷新人数与概率。

## 遗留

- 未构建 Linux/Windows 安装包（用户明确要求先把问题修完再统一构建）。
- 首次刷新人数在内存与缓存均无学期时会触发一次约 8 MB 的课程列表抓取，耗时取决于教务；之后走缓存。
- 页面显示仍为「余量 / 容量」（50/50 不变），概率按实时已选人数计算（已选 50 → 50/51 ≈ 98%）。

## 审查复核

- s1/s2 的 g3 越过原因是阶段设计：两个实现 stage 均被要求「不改 `knowledge/`，由 s3 统一收口」。s3 已更新 `knowledge/规范.md`、`背景.md`、`模块设计.md`，9 份相关摘要均已更新，`omd summary check --sub 选课工具` 无问题。
- 代码缺口：无。s1/s2 的实现与测试均已在 s3 全量验证（47 个测试文件、664 个用例通过）。
- 真实示例复核（用户提供的课程 `888007010A34_11`）：
  - 冷启动 `getCachedPlanCode()` = `2026-2027-1-1`（兜底默认）；
  - `ensureCachedPlanCode` 自动抓取课程列表后推断出 `2026-2027-2-1`，耗时约 7.3 秒并写回缓存；
  - `fetchCourseEnrollment` 查到已选 **64** 人（教务实时值）；
  - 对照错误学期 `2026-2027-1-1` 返回 **0**。
- 遗留：未构建 Linux/Windows 安装包（用户要求先把问题修完再统一构建）。
