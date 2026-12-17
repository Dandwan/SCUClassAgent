# 选课工具/server/src/routers/credentials.ts

## 功能

本地凭据路由（任务 013 s1），挂载在 `/api` 前缀下，统一返回 `{ success, data, error }`：

- `GET /credentials` → `{ items: [{ username, lastUsedAt }] }`；
- `POST /credentials` `{ username, password }` → 保存并返回最新列表；
- `POST /credentials/resolve` `{ username }` → `{ username, password }`，不存在 404；
- `POST /credentials/remove` `{ username }` → 返回剩余列表；
- `POST /credentials/clear` → `{ cleared: true }`。

插件级 `onRequest` 先校验 `request.ip` 为回环，否则 403。保存/列表/删除/清空响应不含密码或密文；resolve 解密失败返回可读 500，不记录敏感内容。

## 关系

### 调用 / 引用

- `选课工具/server/src/credentials/store.ts` — `CredentialStore` / `credentialStore`
- `选课工具/server/src/lib/loopback.ts` — `assertLoopbackAddress`
- `选课工具/server/src/lib/errors.ts` — `AppError` / `isAppError`
- `zod` — 请求体校验

### 被依赖

- `选课工具/server/src/app.ts` — 以 `/api` 前缀注册
- `选课工具/server/tests/routers.credentials.test.ts` — CRUD、resolve、非回环 403 用例

## 关键词

### 导出

- `credentialsRoutes` — `FastifyPluginAsync<CredentialsRoutesOptions>`
- 类型 `CredentialsRoutesOptions` — `store?` 测试注入

## 被依赖

<!-- 无已知消费者 -->
