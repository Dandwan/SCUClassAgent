# 选课工具/server/tests/scraper.courses.test.ts

## 功能

`scraper/courses.ts` 与选课结果解析的 Vitest 用例（任务 012 s5），使用脱敏 JSON/HTML 夹具与 mock 客户端，不访问真实教务：

- 专业限制：包含/排除/全校/无限制解析，专业资格与专业名提取排序。
- 教学时间三种文本格式；自由选课与方案选课字段逐项断言；越界节次解析失败返回 null。
- 多时间段合并：去重排序与教室 `、` 连接。
- `fetchAvailableCourses`：上游拉取、planCode 记录、磁盘/内存缓存命中、`forceRefresh`、关键词/教师/校区/类别/专业过滤、上游 5xx 与非法 JSON 错误。
- 关键词匹配不污染原对象（`matched_fields` 复制）。
- 实时余量：`viewXkCount` 整数解析、异常返回 null、批量更新 `enrolled` 保留 `remaining`。
- 任务 018：`refreshEnrollments` 并发上限（`maxActive ≤ concurrency`）、失败项跳过并计入 `failed`、`onProgress` 次数；网络抓取后自动刷新全部人数并写入新鲜度；缓存命中且新鲜不刷新；`refreshEnrollments: false` 关闭刷新；全部失败时列表照常返回且不标记新鲜。
- 选课结果：从处理中 HTML 提取 redisKey 并轮询成功/冲突失败/缺少 redisKey 回退文本。

## 关系

### 调用 / 引用

- `选课工具/server/src/scraper/courses.ts` — 被测算子。
- `选课工具/server/src/routers/courses.ts` — `extractSelectionResult`。
- `选课工具/server/src/cache/cacheManager.ts` — 临时目录缓存。
- `选课工具/server/tests/fixtures/scraper/courses-free.json` / `courses-plan.json` / `select-result.html` — 脱敏夹具。

## 关键词

### 用例分组

- 专业限制 / 字段解析 / 缓存 / 本地过滤 / 余量 / 选课结果 / 并发人数刷新与全量触发（任务 018）

## 被依赖

<!-- 无已知消费者 -->

