# 选课工具/server/src/app.ts

## 功能

Fastify 应用装配（任务 012 s10 完成，任务 011 s2 注册启动状态路由）：

- `createBaseApp()`：最小实例（cookie 插件、统一错误处理、`GET /api/health`），保留给既有测试与极简场景。
- `createApp(options)`：完整装配 cookie 签名、`@fastify/multipart`、原始字节 Content-Type 兜底、CORS、统一错误处理与全部 `/api` 路由（proxy/schedule/courses/plans/intro/ai/ratings/debugSelect/grab/settings，以及任务 013 s1 新增的 credentials/storage）；新路由均在静态资源与透明代理兜底之前注册，优先级不变。
- `GET /api/health` 返回 `{ status: "ok" }`。
- 启动状态：`GET /api/intro/status` 由 `introRoutes` 提供，按 client 在进程内存记录是否首次，返回 `{show:boolean}`；不写磁盘、不含敏感信息。
- 静态前端：`@fastify/static` 以 `serve:false` 仅提供 `reply.sendFile`，显式注册 `/assets/*`（长缓存、路径穿越校验）、`/favicon.svg`、`/icons.svg`（短缓存）与 SPA 白名单 `/`、`/login`、`/courses`、`/schedule`、`/plans`、`/ratings`、`/settings` 返回 `index.html`（`no-cache`）。
- 透明代理兜底：其余非 `/api` 路径转发教务系统，保留方法/查询串/原始请求体；`/api/*` 不会被兜底转发。
- 优先级由 Fastify 路由树保证：静态/精确 API 路由优先于 `/*` 兜底；未知 `/api` 与未知非 API 路径分别返回 JSON 404「接口不存在」/「Not Found」。
- 统一错误处理：`ZodError` → 422、`AppError` 按状态码返回 `{success:false,error}`（`expose=false` 的 5xx 隐藏内部消息）、Fastify 自身 4xx 保留可读消息；CORS 仅回显 `settings.corsOrigins` 中的来源，OPTIONS 预检返回 204。

## 关系

### 调用 / 引用

- `fastify` / `@fastify/cookie` / `@fastify/multipart` / `@fastify/static`
- `选课工具/server/src/config.ts` — cookie 密钥、CORS 白名单
- `选课工具/server/src/lib/errors.ts` — AppError 语义
- `选课工具/server/src/proxy/handler.ts` — `forwardTransparent`
- `选课工具/server/src/proxy/session.ts` — `clientManager` 与 `JwSessionClient`
- `选课工具/server/src/routers/*.ts` — 全部业务路由与 `ensureSessionId`
- `选课工具/server/src/routers/intro.ts` — 启动状态路由
- `选课工具/server/src/routers/settings.ts` — 网络设置路由
- `选课工具/server/src/routers/credentials.ts` — 本地凭据路由（仅回环）
- `选课工具/server/src/routers/storage.ts` — 本地数据管理路由（打开/清空，仅回环）

### 被依赖

- `选课工具/server/src/index.ts` — `createApp` 经 `startServer` 装配
- `选课工具/server/tests/app.test.ts` / `app.assembly.test.ts` — 健康检查、错误处理与装配优先级
- `选课工具/server/tests/routers.settings.test.ts` — `createBaseApp` 基础实例
- `选课工具/server/tests/routers.intro.test.ts` — 直接挂载 `introRoutes` 验证首次语义

## 关键词

### 函数

- `createBaseApp(options?)` / `createApp(options?)` — 返回 FastifyInstance
- `defaultStaticDir()` — 推导 `<repo>/frontend/dist`
- `registerFrontend()` / `registerTransparentProxy()` / `installCors()` / `installErrorHandling()`

### 选项

- `BaseAppOptions.logger` / `cookieSecret`
- `AppOptions.staticDir` / `enableTransparentProxy` / `proxyManager` / `network`

## 被依赖

<!-- 无已知消费者 -->

