# 选课工具/server/src/proxy/forwarder.ts

## 功能

教务请求转发与登录判定（任务 012 s2），对齐原 Python `proxy/forwarder.py`：

- `fetchAndRewrite`：GET 页面并按 Content-Type 重写 HTML；上游 4xx/5xx 抛可读 502。
- `forwardRequest`：表单请求手动跟随 301/302/303/307/308；**302/301 不把 POST 转 GET，只有 303 转换**（与旧版一致）；携带浏览器 User-Agent/Accept 头，POST 表单编码为 `application/x-www-form-urlencoded`；超过 `MAX_REDIRECTS` 抛 `TooManyRedirects`。
- `detectLoginSuccess`：先检查登录端点/失败参数/登录表单/失败文案，再按 URL 进入教务域、Cookie 含 session/token、正文含选课关键词任一条件判定成功。
- 返回最终响应 Cookie（名称→值）供路由标记登录状态。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 最大重定向次数。
- `选课工具/server/src/lib/errors.ts` — AppError。
- `选课工具/server/src/lib/text.ts` — 按 Content-Type 解码（UTF-8/GB18030 回退）。
- `选课工具/server/src/proxy/rewriter.ts` — HTML 重写。
- `选课工具/server/src/proxy/session.ts` — `JwSessionClient.fetch`。
- `选课工具/server/src/routers/proxy.ts` — login-html/login/submit 使用。
- `选课工具/server/tests/proxy.forwarder.test.ts` — 重定向、Cookie、登录判定用例。

## 关键词

### 函数

- `fetchAndRewrite(client, url)`
- `forwardRequest(client, { method, url, data?, headers? })`
- `detectLoginSuccess(response, cookies)`
- `TooManyRedirects`

## 被依赖

<!-- 无已知消费者 -->

