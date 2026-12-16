# 选课工具/server/src/routers/proxy.ts

## 功能

教务代理路由（任务 012 s2），对齐原 Python `routers/proxy.py`：

- `GET /proxy/login-html`：返回 `{ html }`（重写后的登录页）；失败 502「教务系统暂时无法访问」。
- `GET /proxy/login`：返回重写后的登录页 HTML（兜底）；失败 502。
- `POST /proxy/submit`：透传表单字段；对名称含 `password` 的字段按 `encodePass` 双 MD5 规则结合 `tokenValue` 哈希；转发到 `j_spring_security_check`，跟随重定向并捕获 Cookie；成功 `{success:true}`，失败 `{success:false,error}`（HTTP 200），重定向过多/上游异常 502。
- `GET /proxy/content`：域名白名单 400、无会话 401，按原 Content-Type/状态透传资源。
- `GET /proxy/browse`：导航 `href/action` 重写为 `/api/proxy/browse?url=`，资源保留 `/api/proxy/content?url=`；跟随一次重定向。
- `GET /proxy/status`：返回 `{ logged_in }`；首次访问创建签名会话。
- `GET /proxy/filter-options`：解析教务 `<select>` 得到院系/类别/二级类别/校区，30 分钟缓存；解析失败回退硬编码选项。
- 会话标识：Fastify 签名 cookie `sid`（`randomUUID()`），`sessionIdFromRequest` / `ensureSessionId` 供后续路由复用。
- 任务 012 s5：筛选解析抽为 `FilterOptionsProvider`（可注入会话管理器、TTL、基地址），由代理与课程路由共用；`hardcodedFilterOptions` 对外导出。

## 关系

### 调用 / 引用

- `node:crypto` — `randomUUID`。
- `cheerio` — 筛选下拉解析。
- `fastify` — 插件与请求/响应类型。
- `选课工具/server/src/config.ts` — 教务基地址。
- `选课工具/server/src/lib/hash.ts` — MD5。
- `选课工具/server/src/lib/text.ts` — HTML 解码。
- `选课工具/server/src/models/schemas.ts` — `FilterOption` / `FilterOptions`。
- `选课工具/server/src/proxy/forwarder.ts` — 登录转发与登录判定。
- `选课工具/server/src/proxy/rewriter.ts` — 域名白名单与 HTML 重写。
- `选课工具/server/src/proxy/session.ts` — 会话管理器。
- `选课工具/server/tests/routers.proxy.test.ts` — 路由成功/失败/401/400/502 用例。

## 关键词

### 导出

- `proxyRoutes` — FastifyPluginAsync，接收 `{ manager?, filterCacheTtlMs? }`
- `sessionIdFromRequest` / `ensureSessionId`
- `hashJwPassword` / `md5WithVersion`
- `parseFilterOptionsFromHtml` / `parseCampusesFromHtml`
- `FilterOptionsProvider` / `hardcodedFilterOptions`（任务 012 s5）
- 类型 `FilterOptionsManager` / `FilterOptionsClient` / `FilterOptionsProviderOptions`

## 被依赖

<!-- 无已知消费者 -->

