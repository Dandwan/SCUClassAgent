# 选课工具/server/src/lib/cookies.ts

## 功能

最小可靠的 CookieJar（任务 012 s2），替代原 Python 版 httpx/`http.cookiejar` 的核心行为：

- `parseSetCookie` 解析 name、value、Domain、Path、Max-Age、Expires、Secure、HttpOnly；`Max-Age` 优先于 `Expires`，无过期属性时为会话 cookie（`expires=null`）。
- 无 `Domain` 属性时视为 host-only（`hostOnly=true`，`domain` 取请求主机）；有 `Domain` 时允许自身与子域匹配；`domain` 为空串表示任意主机（兼容手工加载）。
- `cookieDomainMatches` / `cookiePathMatches` 实现域名与 RFC 路径边界匹配；`defaultCookiePath` 取请求路径上级目录。
- `CookieJar` 提供 `getCookieHeader`（按域名/路径/Secure 过滤并剔除过期）、`setCookie` / `setCookieHeaders`（同名同域同路径覆盖，`Max-Age=0` 删除）、`addRecords`、`removeExpired`、`has`、`names`、`clear`。
- `toJSON` / `fromJSON` 提供纯 JSON 序列化；非法条目被丢弃，不抛异常。

## 关系

### 调用 / 引用

- `node:crypto` 无直接依赖，仅使用原生 URL/Date。
- `选课工具/server/src/proxy/session.ts` — 会话客户端的 CookieJar 与 JSON 落盘。
- `选课工具/server/src/proxy/forwarder.ts` — 登录转发的 Cookie 捕获。
- `选课工具/server/tests/lib.cookies.test.ts` — 解析/匹配/过期/往返用例。

## 关键词

### 类型

- `CookieRecord` — `{ name, value, domain, hostOnly, path, expires, secure, httpOnly }`
- `CookieJar`

### 函数

- `parseSetCookie(header, requestUrl, nowMs?)`
- `cookieDomainMatches(host, cookie)`
- `cookiePathMatches(requestPath, cookiePath)`
- `defaultCookiePath(requestUrl)`

## 被依赖

<!-- 无已知消费者 -->

