# 选课工具/server/src/routers/intro.ts

## 功能

启动状态路由（任务 011 s2），Fastify 插件，在 `app.ts` 以 `/api` 前缀注册：

- `GET /api/intro/status`：按 client 标识判断本次是否首次访问，返回 `{success:true,data:{show:boolean}}`。
- 同一 Node 服务进程内，同一 client 第一次返回 `show=true` 并记录，后续返回 `false`；不同 client 各自首次。
- 状态仅保存在进程内存 `Set<string>`（检查与写入之间无 `await`，单线程下原子），不写磁盘；后端重启后自然清空并恢复首次弹窗。
- 不包含任何敏感信息。client 标识复用 `lib/clientId.ts` 的 `X-Client-Id`/签名 `sid` 口径。
- `IntroRoutesOptions.seen` 允许测试注入独立集合，默认每个插件实例一个集合。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/clientId.ts` — `clientIdFromRequest`。
- `fastify` — `FastifyPluginAsync` / 请求上下文。

### 被依赖

- `选课工具/server/src/app.ts` — `createApp` 注册 `/api/intro/status`。
- `选课工具/server/tests/routers.intro.test.ts` — 首次/非首次、client 隔离、cookie 回退、重启恢复用例。

## 关键词

### 导出

- `introRoutes` — `FastifyPluginAsync<IntroRoutesOptions>`
- `IntroRoutesOptions.seen`

### 规则

- 进程内存 / 每 client 仅首次 / 无磁盘写入 / 重启恢复 / 原子记录

## 被依赖

<!-- 无已知消费者 -->

