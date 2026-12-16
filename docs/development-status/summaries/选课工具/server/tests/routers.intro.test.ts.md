# 选课工具/server/tests/routers.intro.test.ts

## 功能

启动状态路由的 Fastify `inject` 用例（任务 011 s2），直接挂载 `introRoutes`，验证：

- 同一 client 同进程首次 `show=true`，第二次起 `false`。
- 不同 client 各自首次。
- 无 `X-Client-Id` 时回退签名 `sid` cookie，携带同一 cookie 的第二次请求为 `false`。
- 新建应用实例（模拟后端重启）后同一 client 恢复首次 `show=true`。
- 不访问真实教务、不写磁盘。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/intro.ts` — 被测路由。
- `选课工具/server/src/app.ts` — `createBaseApp` 提供 cookie 与错误处理。
- `vitest`。

### 被依赖

- 无。

## 关键词

### 用例分组

- 首次语义 / client 隔离 / cookie 回退 / 重启恢复

## 被依赖

<!-- 无已知消费者 -->

