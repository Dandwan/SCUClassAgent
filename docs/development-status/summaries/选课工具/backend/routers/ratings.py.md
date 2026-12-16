# routers/ratings.py

## 功能

教师评价数据管理 API（任务 010 s7），挂在 `/api` 下，响应统一 `{success, data, error}`。
本阶段只做数据管理，不提供搜索/匹配/详情，也不暴露原始文件或本机路径：

- `GET /ratings/status` — 返回 `RatingsStatus`：是否启用、是否已导入、schema 版本、
  生成时间、导入时间、来源、教师/课程/评价计数与错误。
- `POST /ratings/import` — multipart 字段 `file` 上传 zip。分块读取并在超过
  `RATINGS_MAX_ZIP_MB` 时返回 413；空文件 400；`RatingsImportError`（损坏 zip、
  白名单之外的文件、路径穿越/符号链接、缺文件、sha256/行数/schema 错误）400。
  成功时原子安装并自动启用，返回状态。
- `POST /ratings/toggle` — body `{"enabled": bool}`；启用前校验数据，无数据或校验失败 400。
- `DELETE /ratings/data` — 删除本机导入的数据与启用状态，可重复调用。

导入与数据操作经 `run_in_threadpool` 执行，避免阻塞事件循环。

## 关系

### 调用 / 引用

- `config.py` — `RATINGS_MAX_ZIP_MB`
- `models/schemas.py` — `RatingsStatus`、`RatingsToggleRequest`
- `ratings/store.py` — `get_store()`、`RatingsImportError`
- `starlette.concurrency.run_in_threadpool`

### 被导入

- `main.py` — `app.include_router(ratings.router, prefix="/api")`
- `tests/test_ratings_api.py` — 直接挂载 router 做端点测试

## 关键词

### 函数

- `ratings_status()` — GET /ratings/status
- `import_ratings(file)` — POST /ratings/import，分块限流上传
- `toggle_ratings(body)` — POST /ratings/toggle
- `delete_ratings()` — DELETE /ratings/data
- `_error(status_code, message)` / `_ok_status(status)`

## 被依赖

<!-- 无已知消费者 -->
