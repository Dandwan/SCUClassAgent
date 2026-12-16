# 选课工具/server/src/lib/clientId.ts

## 功能

客户端标识解析（任务 011 s2）：

- `CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/` — 合法 `X-Client-Id` 格式。
- `clientIdFromRequest(request, reply)`：优先返回格式合法的 `X-Client-Id`；缺失或不合法时回退 `ensureSessionId(request, reply)` 的签名 `sid` 会话标识。
- 计划路由与启动状态路由共用同一口径，避免复制实现导致隔离行为漂移。
- 仅做标识解析，不写磁盘、不记录敏感信息；会话 cookie 的读取/创建仍由 `routers/proxy.ts` 负责。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/proxy.ts` — `ensureSessionId`。
- `fastify` — `FastifyRequest` / `FastifyReply` 类型。

### 被导入

- `选课工具/server/src/routers/plans.ts` — 计划接口的 client 隔离。
- `选课工具/server/src/routers/intro.ts` — 启动状态的 client 隔离。

## 关键词

### 导出

- `CLIENT_ID_PATTERN`
- `clientIdFromRequest(request, reply)`

### 规则

- `X-Client-Id` 优先 / 缺失回退签名 cookie / 不写盘 / 两路由共用

## 被依赖

<!-- 无已知消费者 -->

