# 选课工具/server/src/routers/ratings.ts

## 功能

教师评价数据 API（任务 012 s3），对齐原 Python `routers/ratings.py`：

- `GET /ratings/status`：启用状态、版本、统计、导入时间。
- `POST /ratings/import`：multipart 上传 zip；缺文件/空文件 400，超 `RATINGS_MAX_ZIP_MB` 413，导入或校验失败 400。
  - 单请求调用 `request.file({ limits: { fileSize: maxBytes } })`，`maxBytes = max(1, ratingsMaxZipMb) × 1 MB`；只放大本接口，multipart 全局 `fileSize`（默认等于 Fastify `bodyLimit` 1 MB）与其它接口不变。
  - 读取循环后检查 `file.file.truncated`，为真立即返回 413 且不把截断缓冲交给 `importZip`；保留 `total > maxBytes` 兜底与空文件检查。
- `POST /ratings/toggle`：`{"enabled": bool}`；无数据启用 400。
- `DELETE /ratings/data`：删除本机数据与状态。
- `GET /ratings/teachers`、`/ratings/courses`：`q`、`limit`（默认 20、上限 100）、`offset`；未启用返回空列表；姓名/学院/别名与课程名/归一化课名匹配，按评价数、名称/键排序。
- `GET /ratings/teachers/detail`、`/ratings/courses/detail`：`key` 走查询参数（含 `|`）；未启用或未找到返回可读 404；评价按 `created_at`、`id` 倒序分页；不返回 `owner`、原始 id 列表或 manifest；课程摘要不返回 `check_dist`。
- `POST /ratings/resolve`、`/ratings/resolve-batch`：返回 `matched`、脱敏教师/课程摘要与方法；批量回显 `course_code`/`seq_code`；无数据时 `matched=false`。
- 响应统一 `{success, data, error}`。

## 关系

### 调用 / 引用

- `fastify` — 插件与请求/响应类型；multipart 由应用装配注册。
- `选课工具/server/src/config.ts` — zip 大小上限。
- `选课工具/server/src/models/schemas.ts` — 请求体与 `RatingsStatus` 类型。
- `选课工具/server/src/ratings/loader.ts` — 展示辅助与类型。
- `选课工具/server/src/ratings/matcher.ts` — `resolve`。
- `选课工具/server/src/ratings/normalize.ts` — 课程搜索归一化。
- `选课工具/server/src/ratings/store.ts` — 状态与数据读取。
- `选课工具/server/tests/routers.ratings.test.ts` — 全部端点用例。

## 关键词

### 导出

- `ratingsRoutes` — FastifyPluginAsync，接收 `{ store? }`
- `RatingsRoutesOptions`

### 语义

- 未启用空搜索 / matched=false / 详情 404 / 不返回评价者身份 / 课程摘要无 check_dist

## 被依赖

<!-- 无已知消费者 -->

