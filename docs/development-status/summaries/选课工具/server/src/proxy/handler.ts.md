# 选课工具/server/src/proxy/handler.ts

## 功能

代理组合入口（任务 012 s2）：

- 重新导出 rewriter / forwarder 的公共函数（对齐 Python `proxy/handler.py` 门面）。
- `forwardTransparent` 为透明代理 catch-all 的可复用转发函数（注册到 Fastify app 留给 s10）：
  - 由 `/` 开头路径与原始查询串拼出教务 URL，仅允许白名单域名（否则 400）；
  - 调用会话客户端并跟随重定向；HTML 以 `defaultPrefix="/"`、`usePath=true` 重写，非 HTML 原样返回 Buffer；
  - 上游异常统一映射为 502「代理请求失败」。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/lib/errors.ts` — AppError。
- `选课工具/server/src/lib/text.ts` — 文本解码。
- `选课工具/server/src/proxy/rewriter.ts` — 白名单与 path 模式重写。
- `选课工具/server/src/proxy/session.ts` — `JwSessionClient`。
- `选课工具/server/tests/proxy.handler.test.ts` — 透明转发用例。

## 关键词

### 函数

- `forwardTransparent(client, { path, query?, method?, body?, contentType? })`
- 再导出 `isDomainAllowed` / `rewriteUrl` / `rewriteHtml` / `TooManyRedirects` / `fetchAndRewrite` / `forwardRequest` / `detectLoginSuccess`

## 被依赖

<!-- 无已知消费者 -->

