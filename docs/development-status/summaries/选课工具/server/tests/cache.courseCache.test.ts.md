# 选课工具/server/tests/cache.courseCache.test.ts

## 功能

`cache/cacheManager.ts` 的 Vitest 用例（任务 012 s5），全部使用系统临时目录：

- 写入/读取保持旧版 JSON 结构（version/cachedAt/expiresAt/count/courses、3 天 TTL）。
- 注入时钟验证过期删除；版本不符与损坏 JSON 删除并返回 null。
- 按模式/全部清理返回文件数。
- 余量补丁仅更新匹配条目与真正变化的 `enrolled`，缺 `enrolled` 跳过，跨模式累计变化次数。
- `info`/`allInfo` 的毫秒时间戳、剩余 TTL、课程数、过期标记、文件大小与缺失状态。
- 任务 018：`set` 写入 `enrollmentsUpdatedAt`、`getEnrollmentsUpdatedAt` 返回毫秒值、`isEnrollmentStale` 按 12 小时阈值判定；旧缓存缺字段视为过期但课程仍可读；`updateEnrollments` 成功后写入刷新时间（值未变也刷新）。

## 关系

### 调用 / 引用

- `选课工具/server/src/cache/cacheManager.ts` — 被测算子。

## 关键词

### 用例分组

- 结构 / TTL / 清理 / 余量补丁 / 状态信息 / 人数新鲜度（任务 018）

## 被依赖

<!-- 无已知消费者 -->

