# 选课工具/server/src/lib/loopback.ts

## 功能

回环地址判定（任务 013 s1）。敏感端点（凭据、打开/清空本地数据）基于 socket `request.ip` 判断是否为 `127.0.0.1`、`::1` 或 `::ffff:127.0.0.1`，不信任可伪造的转发头；非回环地址抛出 403 `AppError`，消息可读且不含内部细节。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/errors.ts` — `AppError`

### 被依赖

- `选课工具/server/src/routers/credentials.ts` — 插件级 `onRequest` 守卫
- `选课工具/server/src/routers/storage.ts` — open/clear 的 `preHandler` 守卫

## 关键词

### 导出

- `isLoopbackAddress(address)` — 纯判定
- `assertLoopbackAddress(address, message?)` — 非回环抛 403

## 被依赖

<!-- 无已知消费者 -->
