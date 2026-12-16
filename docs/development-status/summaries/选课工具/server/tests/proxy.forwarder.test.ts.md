# 选课工具/server/tests/proxy.forwarder.test.ts

## 功能

转发器测试（任务 012 s2）：

- `fetchAndRewrite` 重写 HTML、上游 5xx 抛可读错误；
- `forwardRequest` 跟随 302 并在后续请求携带 Cookie、**302 保留 POST**、303 转 GET 并丢弃表单、超过上限抛 `TooManyRedirects`；
- `detectLoginSuccess` 的失败标记优先、进入教务页面成功、session cookie 或关键词成功。

## 关系

### 调用 / 引用

- `vitest` — 测试框架。
- `选课工具/server/src/proxy/forwarder.ts` — 被测模块。
- `选课工具/server/src/proxy/session.ts` — `JwSessionClient` 与 mock 请求。
- `选课工具/server/tests/proxy.helpers.ts` — mock 响应工具。

## 关键词

- 全部 mock，不访问真实教务。

## 被依赖

<!-- 无已知消费者 -->

