# 选课工具/server/tests/proxy.helpers.ts

## 功能

代理测试共用工具（任务 012 s2）：

- `mockResponse(url, init)` 构造完整 `HttpResponse`（含 `setCookie`）；
- `createMockRequestFn(handler)` 把同步/异步 handler 包装为 `SessionRequestFn`；
- `sidCookieHeader(headers)` 从响应头提取首个 `sid` cookie 的 `name=value`。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/http.ts` — `HttpResponse` / `HttpRequestOptions`。
- `选课工具/server/src/proxy/session.ts` — `SessionRequestFn`。
- `选课工具/server/tests/proxy.session.test.ts` / `proxy.forwarder.test.ts` / `proxy.handler.test.ts` / `routers.proxy.test.ts` — 复用。

## 关键词

- 测试辅助，不访问网络。

## 被依赖

<!-- 无已知消费者 -->

