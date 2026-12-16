# 选课工具/server/src/lib/http.ts

## 功能

undici HTTP 请求封装，对齐原 Python httpx 用法：

- `isAllowedDomain` 按白名单做精确或子域匹配（与 Python `is_domain_allowed` 一致）；
- `dispatcherForUrl` 仅对教务白名单域名使用放宽 TLS 的 `Agent`，其余使用默认校验的 `Agent`；
- `httpRequest` 默认手动跟随 301/302/303/307/308，受 `MAX_REDIRECTS` 限制；303 或 POST 的 301/302 转 GET；使用 `AbortSignal.timeout` 实现超时；
- 连接失败/超时/取消映射为可读 `AppError`（502）；
- `httpRequestText` 按 Content-Type 解码（UTF-8 优先，GB18030 回退），`httpRequestJson` 解析 JSON；
- `closeHttpAgents` 释放共享 Agent。
- 任务 012 s2：`HttpResponse` 新增 `setCookie: string[]`，保留未合并的原始 `Set-Cookie` 头（避免 Expires 逗号被合并破坏），供会话 CookieJar 逐条解析。

## 关系

### 调用 / 引用

- `undici` — Agent / request
- `选课工具/server/src/config.ts` — 白名单、超时、重定向上限
- `选课工具/server/src/lib/errors.ts` — AppError
- `选课工具/server/src/lib/text.ts` — 文本解码

## 被依赖

- `选课工具/server/src/index.ts` — 退出时关闭 Agent
- `选课工具/server/src/proxy/session.ts` — 会话客户端请求

## 关键词

### 函数

- `isAllowedDomain(target, allowedDomains?)`
- `dispatcherForUrl(target, allowedDomains?)`
- `httpRequest(target, options)` — 完整响应（含 `setCookie`）
- `httpRequestText` / `httpRequestJson`
- `closeHttpAgents()`

### 选项

- `HttpRequestOptions.method/headers/body/timeoutMs/maxRedirects/allowedDomains/signal/followRedirects`
