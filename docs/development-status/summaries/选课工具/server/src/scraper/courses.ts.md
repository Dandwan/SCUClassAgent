# 选课工具/server/src/scraper/courses.ts

## 功能

可选课程爬取与解析（任务 012 s5），逐项对齐原 Python `scraper/courses.py`：

- 四种模式：`free`/`plan`/`depart`/`school`；各模式 POST form 调用对应 `courseList`，未知模式回退 `free`。
- 字段映射：自由选课 `rwRxkZlList` 与方案选课 `rwfalist` 的课程号/课序号/课程名/教师/学分/考试类型/院系/类别（含二级）/选课方式/限制/时间/校区/教室/容量/余量/周次描述；系任选与校任选复用自由选课解析。
- 时间：优先 `skxq/skjc/cxjc`（或方案 `weekNum/courseStartNum/continuingSession`）；缺失时从 `sjdd` 文本解析 `星期X[Y-Z节]`、`周X第Y-Z节`、`星期/周X Y-Z节`。
- 多时间段合并：同一 `(course_code, seq_code)` 合并 `time_slots`（去重排序）与教室（`、` 连接）。
- 专业限制：`parseRestriction` / `isMajorEligible` / `extractMajorsFromCourses` 移植包含/排除/全校/兜底模式与 bigram 匹配；本地过滤支持关键词（附 `matched_fields`）、教师、校区、院系、类别与用户专业。
- 缓存：进程内按（客户端, 模式）缓存 `CACHE_TTL` 秒；磁盘缓存由 `CourseCache` 承担；`forceRefresh` 跳过两者；提取并记忆 `zxjxjhh`（`getCachedPlanCode`，兜底 `settings.planCode`）。
- 实时余量：`fetchCourseEnrollment` 调 `viewXkCount` 返回已选人数（失败 null）；`refreshEnrollments` 以可配置并发（默认 8，限制 1–16）就地更新 `enrolled`、失败跳过并返回 `{updated, failed}`，支持 `onProgress`/`shouldStop`；`batchFetchEnrollments` 保留兼容（内部以并发 1 顺序调用）并保留 `remaining`。
- 全量刷新触发（任务 018）：`fetchAvailableCourses` 在网络抓取课程列表后，若人数新鲜度未知/过期（`ENROLLMENT_STALE_SECONDS`，默认 12 小时）则调用 `refreshEnrollments` 刷新全部人数并用 `enrollmentsUpdatedAt` 写回缓存；缓存命中不刷新；刷新失败不阻断列表（降级旧值/0）。`refreshEnrollments: false` 可关闭（`ensureCachedPlanCode` 等仅需学期/专业的路径）。
- 单门解析失败跳过；上游非 2xx/非法 JSON 抛出 502 语义错误；`resetCourseScraperState` 供测试清理进程内状态。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 基地址、`PLAN_CODE`、`CACHE_TTL`。
- `选课工具/server/src/cache/cacheManager.ts` — 课程磁盘缓存。
- `选课工具/server/src/lib/text.ts` — 响应解码（UTF-8/GB18030）。
- `选课工具/server/src/lib/errors.ts` — `upstreamError`。
- `选课工具/server/src/models/schemas.ts` — `CourseInfo` / `TimeSlot` / `courseInfoSchema`。

### 被导入

- `选课工具/server/src/routers/courses.ts` — 课程列表、专业、详情、余量刷新。
- `选课工具/server/src/routers/schedule.ts`、`debugSelect.ts` — 共享 `ScraperClient` 类型。
- `选课工具/server/tests/scraper.courses.test.ts` — 解析与缓存用例。

## 关键词

### 导出

- `fetchAvailableCourses` / `parseCourseListResponse` / `parseFreeCourse` / `parsePlanCourse`
- `parseRestriction` / `isMajorEligible` / `extractMajorsFromCourses` / `applyLocalFilters`
- `parseTeacher` / `parseTeachingTime` / `parseInteger` / `mergeMultiSlotCourses`
- `fetchCourseEnrollment` / `refreshEnrollments` / `batchFetchEnrollments` / `getCachedPlanCode` / `resetCourseScraperState`
- 类型 `CourseMode` / `ScraperClient` / `CourseScraperFilters` / `FetchAvailableCoursesOptions` / `EnrollmentTarget` / `RefreshEnrollmentsOptions` / `RefreshEnrollmentsResult`

## 被依赖

<!-- 无已知消费者 -->

