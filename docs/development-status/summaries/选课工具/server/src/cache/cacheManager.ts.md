# 选课工具/server/src/cache/cacheManager.ts

## 功能

课程全量磁盘缓存（任务 012 s5），对齐原 Python `cache/cache_manager.py`：

- 每个模式一个 `{mode}.json`，结构保持 `{version, cachedAt, expiresAt, count, courses}`；默认 TTL 3 天、版本 1。任务 016 起可选 `planCode`，任务 018 起可选 `enrollmentsUpdatedAt`（人数刷新时间，毫秒）；旧文件缺字段仍可读。
- 目录取 `COURSE_CACHE_DIR`（默认 `<dataDir>/courses`），不写项目目录/安装目录；原子写入。
- `get`：过期、版本不符或任一课程校验失败时删除文件并返回 `null`；`set(mode, courses, planCode?, enrollmentsUpdatedAt?)`：覆盖写入，失败静默不影响主流程。
- `delete(mode?)`：按模式或全部删除，返回文件数。
- `updateEnrollments`：遍历所有模式文件，仅更新匹配 `(course_code, seq_code)` 的 `enrolled`，返回实际变化条数；缺 `enrolled` 跳过；匹配写入成功后同步记录 `enrollmentsUpdatedAt`（值未变也刷新）。
- `getEnrollmentsUpdatedAt` / `isEnrollmentStale`（任务 018）：读取/判断人数刷新时间，缺失（旧缓存/未知）或超过 `maxAgeSeconds` 视为过期；读取异常按过期处理。
- `info` / `allInfo`：返回毫秒时间戳、剩余 TTL、课程数、过期标记与文件大小；缺失返回 `{exists:false, mode}`。
- 读写异步（Node `fs/promises`），对外语义与 Python 版一致。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — `COURSE_CACHE_DIR`。
- `选课工具/server/src/lib/json.ts` — 原子 JSON 读写、目录创建、删除。
- `选课工具/server/src/models/schemas.ts` — `CourseInfo` / `courseInfoSchema`。

### 被导入

- `选课工具/server/src/scraper/courses.ts` — 读写课程缓存。
- `选课工具/server/src/routers/courses.ts` — 缓存状态、清理、余量补丁与专业提取。
- `选课工具/server/tests/cache.courseCache.test.ts` — TTL/版本/损坏/补丁用例。

## 关键词

### 导出

- `CourseCache` / `courseCache` / `EnrollmentPatch` / `CourseCacheInfo` / `CourseCacheEntry`
- `getEnrollmentsUpdatedAt` / `isEnrollmentStale`（实例方法）
- `COURSE_CACHE_VERSION` / `COURSE_CACHE_TTL_SECONDS`

## 被依赖

<!-- 无已知消费者 -->

