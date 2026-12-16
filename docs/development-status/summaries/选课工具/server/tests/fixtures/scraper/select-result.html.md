# 选课工具/server/tests/fixtures/scraper/select-result.html

## 功能

选课 `waitingfor` 处理中页面脱敏夹具（任务 012 s5）：

- 包含 `var redisKey = "rk-123";` 脚本与处理中提示文本。
- 用于断言 `extractSelectionResult` 提取 redisKey、轮询 `selectResult/query` 并解析成功/失败消息。

## 关系

### 调用 / 引用

- `选课工具/server/tests/scraper.courses.test.ts` — 选课结果解析用例。

## 关键词

### 内容

- 脱敏 HTML / redisKey / 选课结果轮询

## 被依赖

<!-- 无已知消费者 -->

