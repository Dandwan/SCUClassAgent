# 016 — 自动推断学期与选中概率加一

## §1 概述

「刷新人数」在当前选课学期与默认 `PLAN_CODE` 不一致时查到 0 人；课程选中概率口径也需改为「剩余名额 ÷（已选人数 + 1）」。本任务让学期从教务课程列表响应的 `zxjxjhh` 自动推断并持久化，同时统一前后端与计划分析的概率公式。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 用户已明确要求**自动推断学期**，不得把默认学期改成写死的 `2026-2027-2-1`；`settings.planCode` 只保留为最终兜底。
- ⚠️ 旧课程缓存文件没有 `planCode` 字段。必须向后兼容读取；缺失时自动抓一次课程列表推断并写回，而不是直接报错或继续用错误默认值。
- ⚠️ 概率改成 `remaining / (enrolled + 1)` 后，`enrolled = 0` 的未刷新课程仍会得到 100%；这是口径的必然结果，但必须保证「能查到时优先使用真实 enrolled」，不能把查询失败静默当 0。

## §2 触发停下报告的红线

- 若自动推断需要在服务端新增依赖或修改 `viewXkCount` 的协议，立即停下报告。
- 若抓取一次课程列表的耗时导致刷新人数接口超过 60 秒，停下报告并讨论更轻量的学期来源。
- 若概率公式变更导致超过 30% 的既有测试需要重写（而非调整期望值），停下报告。
- 不得在 Linux 上构建安装包（用户明确要求先不构建）。

## §3 文件变更指导

### 将修改的文件

**P0 后端（s1）**

- `选课工具/server/src/cache/cacheManager.ts`
  - `CourseCacheEntry` 增加可选 `planCode?: string`，保持旧文件可读。
  - `set(mode, courses, planCode?)` 写入 `planCode`。
  - 新增 `getPlanCode(mode): Promise<string | null>`：读取同文件，校验 `version` 与 TTL 后返回非空 `planCode`，缺失返回 null，不因字段缺失删除缓存。
- `选课工具/server/src/scraper/courses.ts`
  - 导出 `setCachedPlanCode(value: string)`（与 `getCachedPlanCode` 配套）。
  - `fetchAvailableCourses`：命中磁盘缓存后尝试 `cache.getPlanCode(mode)` 并恢复内存 `cachedPlanCode`；抓取成功后 `cache.set(mode, courses, planCode)`。
  - 新增 `ensureCachedPlanCode(client, cache, options)`：单飞（模块级 Promise 去重）获取学期。顺序：内存 `cachedPlanCode` → 依次读取各模式缓存 `getPlanCode` → 调用一次 `fetchAvailableCourses(client, { mode: "free", cache })`（走网络并写缓存，从而得到 `zxjxjhh`）。返回最终 planCode；失败时回退 `settings.planCode` 并让调用方继续（不抛 500）。
- `选课工具/server/src/routers/courses.ts`
  - `POST /courses/refresh-enrollments` 在循环前 `await ensureCachedPlanCode(...)`，再使用 `getCachedPlanCode()`。
  - 三处概率之一 `selectionProbability`：`capacity <= 0 → 0`；直选 `remaining > 0 ? 1 : 0`；`enrolled = enrolled > 0 ? enrolled : max(0, capacity - remaining)`；返回 `clamp(remaining / (enrolled + 1), 0, 1)`。
- `选课工具/server/src/plans/analysis.ts`
  - `selectionProbability` 使用与课程完全相同的口径；保留 `forced/schedule/locked/required → 1`、`!selectable → 0` 的优先语义。
- `选课工具/server/tests/cache.test.ts`（或现有缓存测试）、`scraper.courses.test.ts`、`routers.courses.test.ts`、`plans.analysis.test.ts`、`plans.series.test.ts`：
  - 缓存：写入/恢复 `planCode`、旧文件缺字段可读、TTL 过期不返回 planCode。
  - 推断：无内存值时从缓存恢复；缓存也没有时只抓一次列表并设置；并发调用共享同一个 Promise。
  - 刷新人数：mock `fetchCourseEnrollment` 捕获实际传入的 planCode，断言使用推断值而非默认值。
  - 概率：`remaining=1, enrolled=49 → 1/50=0.02`；`remaining=50, enrolled=50 → 50/51≈0.9804`；`enrolled=0, remaining=50, capacity=50 → 1.0`；直选、capacity=0、clamp。

**P0 前端（s2）**

- `选课工具/frontend/src/pages/CoursesPage.tsx` 的 `calcProbability`：与后端同一公式（`enrolled + 1`）。
- 前端无单测，使用 `npm run build` 与 `npm run lint` 验证；不新增依赖。

**P1 文档（s3）**

- `knowledge/规范.md`：学期自动推断规则（来源、持久化、缺失时抓一次列表、`settings.planCode` 仅兜底）与概率新公式。
- 相关源码摘要：`cacheManager.ts`、`scraper/courses.ts`、`routers/courses.ts`、`plans/analysis.ts`、`CoursesPage.tsx` 及测试。

### 将创建的文件

- 无新增源文件；测试补在既有文件。

### 将删除的文件

- 无。

## §4 约束与注意事项

- `settings.planCode` 与 `PLAN_CODE` 继续存在，但只作最终兜底；不得把任何具体学期写死为默认目标。
- 缓存格式新增字段必须向后兼容：旧文件无 `planCode` 时不删除、不报错。
- `ensureCachedPlanCode` 必须单飞，避免多个「刷新人数」并发触发多次 8 MB 列表抓取；抓取失败回退默认值，不阻断课程浏览。
- 不改教务抓取 URL、请求参数与解析字段；不改评价、AI、抢课。
- 不构建安装包。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| server/src/cache/cacheManager.ts | ~300 | +25 | ~325 |
| server/src/scraper/courses.ts | ~1100 | +40 | ~1140 |
| server/src/routers/courses.ts | ~850 | +12 | ~862 |
| server/src/plans/analysis.ts | ~800 | +6 | ~806 |
| frontend/src/pages/CoursesPage.tsx | ~1800 | +3 | ~1803 |
| 测试（4 个文件） | — | +120 | — |
| 文档/摘要 | — | +50 | — |

合计：约 256 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 学期推断不得并发重复抓取；失败必须可读降级。
- 概率三处公式逐字一致，结果 0–1，无 NaN/Infinity。
- 刷新人数成功时使用真实学期查询；单门失败跳过，不中断整批。
- 日志不包含 Cookie、课程正文或敏感信息。

## §7 疑问

已确认：
- 官方页面「50/63」= 余量 50 / 已选 63。
- 概率口径 = 余量 ÷（已选人数 + 1）。
- 学期必须自动推断，不写死。

## §8 测试流程

1. `cd 选课工具/server && npm test`（全量）、`npm run typecheck`。
2. 定向用例：cache、scraper.courses、routers.courses、plans.analysis、plans.series。
3. `cd 选课工具/frontend && npm run build && npm run lint`。
4. 本机真实会话验证：用 `2026-2027-2-1` 调 `viewXkCount` 返回 63；用错误学期返回 0（作为对照，不写入测试）。
5. 不构建安装包；记录为遗留。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 缓存持久化/恢复、单飞推断、刷新人数用推断学期；后端测试与 typecheck 通过 | 停下报告 |
| s2 | 前端公式同步，build/lint 通过 | 停下报告 |
| s3 | 全量测试通过、知识库与摘要更新、单提交 | 停下报告 |

## §9 提交约束

源码、测试、摘要、知识库与报告捆绑在同一提交内；不包含构建产物。

## §10 实施者打勾 checklist

- [ ] 缓存持久化并恢复 `planCode`，旧缓存兼容
- [ ] `ensureCachedPlanCode` 单飞，缺失时抓一次列表推断
- [ ] 刷新人数使用推断学期（真实 63 人可查到）
- [ ] 三处概率改为 `remaining / (enrolled + 1)`
- [ ] 测试、typecheck、前端 build/lint 通过
- [ ] 知识库与摘要更新
