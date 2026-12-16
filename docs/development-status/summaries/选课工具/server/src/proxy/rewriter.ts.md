# 选课工具/server/src/proxy/rewriter.ts

## 功能

教务 HTML URL 重写（任务 012 s2），对齐原 Python `proxy/rewriter.py`：

- `isDomainAllowed` 复用 `lib/http` 的白名单判断（精确或子域）。
- `rewriteUrl` 把白名单内 URL 改写为代理路径；`data:`、`#` 锚点、外部域名返回 null。
- query 模式（默认）输出 `/api/proxy/content?url=<pythonQuote(绝对URL)>`；`pythonQuote` 对齐 Python `quote(safe="")`（额外编码 `!'()*`）。
- path 模式（`usePath=true`）只返回 `pathname + search + hash`，供透明代理 catch-all 使用。
- `rewriteHtml` 用 cheerio 重写 `action/href/src/data-url/data-src`，可按属性覆盖前缀（`/proxy/browse?url=`），并重写 `<style>` 与 `style` 属性中的 CSS `url(...)`，跳过 `data:`。

## 关系

### 调用 / 引用

- `cheerio` — HTML 解析与修改。
- `选课工具/server/src/config.ts` — 教务域名白名单。
- `选课工具/server/src/lib/http.ts` — `isAllowedDomain`。
- `选课工具/server/src/proxy/forwarder.ts` — 页面转发后调用 `rewriteHtml`。
- `选课工具/server/src/proxy/handler.ts` — 透明代理 path 模式重写。
- `选课工具/server/src/routers/proxy.ts` — login/browse 重写。
- `选课工具/server/tests/proxy.rewriter.test.ts` — 属性、CSS、白名单与 path 模式用例。

## 关键词

### 函数

- `isDomainAllowed(url, allowedDomains?)`
- `pythonQuote(value)`
- `rewriteUrl(rawUrl, pageUrl, { proxyPrefix?, usePath? })`
- `rewriteHtml(html, baseUrl, { attrPrefixes?, defaultPrefix?, usePath? })`

## 被依赖

<!-- 无已知消费者 -->

