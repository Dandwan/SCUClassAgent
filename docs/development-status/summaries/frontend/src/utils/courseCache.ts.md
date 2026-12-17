# frontend/src/utils/courseCache.ts

## 功能

课程缓存服务。作为后端磁盘缓存的前端代理层：实际数据由后端自动缓存（3 天 TTL），前端通过 API 查询缓存状态并读取全量课程；保留与旧 IndexedDB 实现相同的函数签名，使调用方无需修改。

读取流程：先 `GET /api/courses/cache?mode=...` 查询缓存状态，存在且未过期时再 `GET /api/courses` 取全量数据；任一步失败或无缓存返回 `null`，由调用方触发正常获取。写缓存由后端自动完成，前端相关写入函数为空实现。

任务 005 s3 构建修复：`setFullCache` 的未使用 `mode` 参数改名为 `_mode`，不改变行为。

## 关系

### 被导入

- `pages/CoursesPage.tsx` — 全量/页面缓存读写与清理
- `pages/DashboardPage.tsx` — 缓存总量与时间提示
- `hooks/useCourses.ts` — `getFullCache()` 读取全量缓存

## 关键词

### 常量

- `CACHE_TTL` — 3 天（毫秒）

### 函数

- `getFullCache(mode)` — 读取后端全量缓存，返回 `CourseInfo[] | null`
- `setFullCache(_mode, _courses)` — 空实现（后端自动缓存）
- `clearFullCache(mode?)` — 清除后端全量缓存
- `getPageCache()` / `setPageCache()` / `clearPageCache()` — 兼容保留的空实现
- `clearAllCache()` — 清空全部缓存
- `getCacheInfo()` — 返回全量模式、过期状态、页面数与总体积
- `isExpired(cachedAt)` — 按 TTL 判断过期

## 被依赖

<!-- 无已知消费者 -->

