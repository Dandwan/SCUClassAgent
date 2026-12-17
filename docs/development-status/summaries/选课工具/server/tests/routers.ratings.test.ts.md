# 选课工具/server/tests/routers.ratings.test.ts

## 功能

`routers/ratings.ts` 与 `ratings/store.ts` 的 Vitest 集成用例（任务 012 s3），移植原 Python `test_ratings_api.py` 并补充 zip / 查询参数用例：

- Fastify `inject` + `@fastify/multipart`，内存构造 zip（`fflate`），数据目录与状态文件均在 `fs.mkdtemp(os.tmpdir())`，测试后清理。
- 测试应用按生产装配注册 multipart（不配置全局 `limits`，默认 `fileSize` = Fastify `bodyLimit` 1 MB），确保大文件用例依赖路由内单请求 `fileSize`，而不是测试环境放宽。
- 搜索：教师/课程、同名跨学院、空查询、分页、未知课程。
- 详情：教师档案与评价、课程分页、limit 上限 100、未知 key 404、含 `|` 的 key 走查询参数、课程视图不泄露考勤字段与评价者身份。
- resolve / resolve-batch：精确、体育前缀、同名跨学院、批量回显、空列表、无数据未匹配。
- 未启用：搜索空列表、resolve matched=false、详情 404「未启用」、停用后语义。
- 状态：初始空/禁用、无数据启用 400。
- 导入：成功持久化、状态一致、第二次替换且无 `.import-`/`.backup-` 残留；用 `randomBytes` 高熵正文生成压缩后 >1 MB 的合法 zip（manifest + 三个 jsonl，行数/sha256/字段满足 loader 校验），断言 200 与计数正确。
- 导入拒绝：超大 413、超过单请求限制的真实 zip 被截断返回 413 且旧数据不变、损坏 zip、路径穿越、绝对路径、符号链接、缺文件、sha256 回滚、schema_version。
- 启停与删除、`ALLOWED_FILES` 白名单。

## 关系

### 调用 / 引用

- `@fastify/multipart`、`fastify`、`fflate` — multipart 与 zip 构造。
- `node:crypto`、`node:fs/promises`、`node:os`、`node:path` — 临时数据与校验。
- `选课工具/server/src/config.ts` — zip 大小限制。
- `选课工具/server/src/routers/ratings.ts` — 被测路由。
- `选课工具/server/src/ratings/store.ts` — 被测存储与白名单。

## 关键词

### 用例分组

- 搜索 / 详情 / resolve / 未启用 / 状态 / 导入（含 >1 MB 大文件）/ 导入拒绝（含截断 413）/ 启停删除 / 白名单

## 被依赖

<!-- 无已知消费者 -->

