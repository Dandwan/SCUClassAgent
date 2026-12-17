# 选课工具/server/src/routers/courses.ts

## 功能

课程 API 路由（任务 012 s5），对齐原 Python `routers/courses.py`：

- `GET /courses`：模式/关键词/教师/校区/院系/类别/专业/冲突/概率/分页筛选；选中概率统一为 `clamp(remaining / (enrolled + 1), 0, 1)`（任务 016），未刷新人数时用 `capacity - remaining` 回退估算；分页后用 `viewXkCount` 补实时已选人数并重算概率/排序。
- `POST /courses/refresh-enrollments`：先 `ensureCachedPlanCode` 自动推断学期，再顺序查询指定课程实时已选人数；中断检测只能看 `reply.raw.destroyed`（任务 017：真实 HTTP POST 中 `request.raw.destroyed` 为 true，会让循环在第一门课前退出）。
- `GET /courses/filters`：复用 `FilterOptionsProvider`，失败 502「筛选选项获取失败」。
- `GET /courses/majors`：从四个模式缓存提取专业（无缓存先拉 free）。
- `GET/DELETE /courses/cache`、`PATCH /courses/cache/enrollments`：缓存状态/清理/余量补丁；任务 013 s4 起补丁请求体允许携带 `enrolled` 并写回缓存，缺失时仍跳过（兼容旧契约）。
- `GET /courses/select/captcha`：验证码图片 Base64 DataURL。
- `GET /courses/{course_code}`：单门详情，未找到 404。
- `POST /courses/select` 与 `/courses/select-batch`：获取 tokenValue/fajhh → `checkInputCodeAndSubmit` → `waitingfor` → JSON/HTML（轮询 `selectResult/query`）；单门失败不影响批量，汇总成功/需验证码/失败数。
- 所有端点要求已登录；响应统一 `{success,data,error}`，401/404/422/502 与旧版一致。
- 导出 `fetchTokenValue` / `fetchFajhh` / `extractSelectionResult` / `doSingleSelect` 供调试路由与测试复用。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/cache/cacheManager.ts` — 课程缓存。
- `选课工具/server/src/models/schemas.ts` — 选课/余量请求与结果模型。
- `选课工具/server/src/scraper/courses.ts` — 课程解析、余量查询、本地过滤。
- `选课工具/server/src/scraper/schedule.ts` — 冲突过滤。
- `选课工具/server/src/routers/proxy.ts` — 会话标识与筛选选项提供器。
- `选课工具/server/src/proxy/session.ts` — 默认会话管理器。
- `cheerio` / `zod` — HTML 解析与查询参数校验。

### 被导入

- `选课工具/server/src/routers/debugSelect.ts` — 共享客户端类型（不共享流程函数）。
- `选课工具/server/tests/routers.courses.test.ts` — 路由用例。

## 关键词

### 导出

- `courseRoutes` — FastifyPluginAsync，接收 `{ manager?, cache?, filterOptions?, baseUrl? }`
- `fetchTokenValue` / `fetchFajhh` / `extractSelectionResult` / `doSingleSelect`
- `selectionProbability` — 导出供概率公式单元测试（任务 013 s4）
- 类型 `CourseSessionManager` / `CourseRoutesOptions`

## 任务 013 s4 / 014 s3（选中概率）

- `selectionProbability` 公式：`capacity <= 0 → 0`；`selection_mode` 含「直选」时 `remaining > 0 ? 1 : 0`；否则 `enrolled = enrolled > 0 ? enrolled : max(0, capacity - remaining)`；`enrolled <= 0 → 1`；最后 `clamp(remaining / enrolled, 0, 1)`。
- 任务 014 s3 起，缓存未刷新已选人数（`enrolled = 0`）不再恒为 100%：`remaining=1, capacity=50` 回退为 `1/49 ≈ 2%`。结果始终有限且在 0–1，与前端 `calcProbability`、`plans/analysis.ts` 逐字一致。
- `PATCH /courses/cache/enrollments` 使用本地 `enrollmentCachePatchSchema` 解析，保留 `enrolled` 字段后交由 `cache.updateEnrollments` 持久化。

## 被依赖

<!-- 无已知消费者 -->

