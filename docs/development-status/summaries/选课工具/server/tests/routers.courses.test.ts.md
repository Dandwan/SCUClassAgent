# 选课工具/server/tests/routers.courses.test.ts

## 功能

课程/课表/调试路由的 Fastify `inject` 用例（任务 012 s5），注入 mock 会话管理器与教务客户端，不访问真实网络和账号：

- 未登录时 `/courses` 与 `/schedule` 返回 401。
- `/courses`：分页、实时余量、概率计算、`skip_enrollments`、概率排序、冲突过滤、关键词 `matched_fields`、非法分页 422、上游失败 502。
- `/courses/refresh-enrollments` 逐门查询；缓存 GET/DELETE、补丁按旧契约返回 0；专业提取；注入筛选提供器。
- 验证码 Base64 DataURL；课程详情命中与 404。
- 单门选课成功/需要验证码；批量选课结果与汇总。
- 课表成功与 502；调试端点四步流程。
- 签名 `sid` cookie 通过测试路由生成，夹具使用脱敏数据。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/courses.ts` / `schedule.ts` / `debugSelect.ts` — 被测算子。
- `选课工具/server/src/app.ts` — 基础 Fastify 应用与统一错误处理。
- `选课工具/server/src/cache/cacheManager.ts` — 临时目录缓存。
- `选课工具/server/tests/fixtures/scraper/*.json` — 脱敏夹具。

## 关键词

### 用例分组

- 鉴权 / 课程列表 / 选中概率公式 / 余量 / 缓存 / 验证码 / 详情 / 选课 / 课表 / 调试

## 任务 013 s4（概率与缓存补丁）

- 「返回分页课程并计算选中概率」期望改为 `30 / 40`（余量 ÷ 已选人数）。
- 新增「选中概率公式」用例：正常 enrolled、enrolled=0 → 100%、容量 0 → 0、直选有余量/无余量、余量大于已选时 clamp 到 1。
- 任务 014 s3 更新：`remaining=1, capacity=50, enrolled=0` 回退为 `1/49 ≈ 2%`；余量为 0 且人数缺失 → 0；回退后已选仍为 0 → 1；容量 0 始终 0；`enrolled=10, remaining=5` → 0.5 且真实人数优先于回退；新增结果有限且在 0–1 的断言。
- 缓存补丁用例新增携带 `enrolled` 的 PATCH，断言缓存更新条数为 1；仅课程标识的旧请求仍返回 0（兼容）。

## 被依赖

<!-- 无已知消费者 -->

