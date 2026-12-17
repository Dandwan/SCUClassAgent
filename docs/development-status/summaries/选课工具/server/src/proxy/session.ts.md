# 选课工具/server/src/proxy/session.ts

## 功能

按 `session_id` 管理教务会话客户端（任务 012 s2），对齐原 Python `proxy/session.py`：

- `JwSessionClient` 持有 `CookieJar`，使用 `lib/http` 的 undici 请求（教务域名放宽 TLS、超时、手动重定向）；`fetch` 逐跳处理重定向并在每一跳捕获 `Set-Cookie`，默认不跟随重定向（与旧 httpx 客户端一致）。
- `JwSessionManager` 维护 `session_id → { client, loggedIn, lastAccess }`，以 `KeyedMutex` 串行化。
- Cookie 落盘改为 JSON：默认目录 `settings.sessionsDir`（任务 013 s1，即 `<dataDir>/sessions`），文件名 `<sha256(session_id)[:32]>.json`（文件 0600、目录 0700）；**旧 `.pkl` 忽略且不删除**。
- 保留启动时加载最新 JSON cookie 并请求课表接口远程校验、`logged_in` 判定（存在 `JSESSIONID` / `student.urpSoft.cn`）、共享启动 cookie 回退、登录前 `deleteAllCookies`、闲置 `SESSION_IDLE_MINUTES` 清理、`destroy` 删除会话文件。
- 损坏的 session JSON 在按会话加载时删除并回退空会话。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 教务基地址、超时、重定向、闲置分钟、planCode 与 `sessionsDir`。
- `选课工具/server/src/lib/cookies.ts` — CookieJar 与 JSON 往返。
- `选课工具/server/src/lib/http.ts` — `httpRequest` 与原始 `Set-Cookie` 头。
- `选课工具/server/src/lib/hash.ts` — `clientHash` 生成文件名。
- `选课工具/server/src/lib/json.ts` — 原子写入与删除。
- `选课工具/server/src/lib/lock.ts` — 会话管理器互斥。
- `选课工具/server/src/proxy/forwarder.ts` — 登录与页面转发。
- `选课工具/server/src/routers/proxy.ts` — 路由获取会话客户端。
- `选课工具/server/tests/proxy.session.test.ts` — 落盘、启动校验、闲置清理用例。

## 关键词

### 类与函数

- `JwSessionClient` — `fetch` / `get` / `resolveUrl` / `jar`
- `JwSessionManager` — `getOrCreate` / `saveCookies` / `setLoggedIn` / `isLoggedIn` / `getClient` / `destroy` / `cleanupExpired` / `deleteAllCookies` / `validateOnStartup` / `findLatestCookieFile`
- `sessionCookieFileName(sessionId)`
- 全局单例 `clientManager` 与便捷函数 `getJwSession` / `saveCookies` / `isLoggedIn` / `setLoggedIn` / `getClient` / `deleteAllCookies` / `validateOnStartup`

### 选项

- `JwSessionManagerOptions.cookieDir / config / requestFn / now / baseUrl` — 测试注入临时目录、注入时钟与 mock 请求，不联网。

## 被依赖

<!-- 无已知消费者 -->

