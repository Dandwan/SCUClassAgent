# 选课工具/server/tests/routers.credentials.test.ts

## 功能

凭据路由的 Vitest 用例：用 `createBaseApp` + 临时存储挂载 `credentialsRoutes`，验证保存/列表/resolve/删除/清空全流程、列表与保存响应不含密码、resolve 不存在返回 404、空用户名 422 与纯空白 400、非回环地址访问所有端点均 403、`::1` 与 `::ffff:127.0.0.1` 可访问。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/credentials.ts` — `credentialsRoutes`
- `选课工具/server/src/credentials/store.ts` — 测试注入临时文件与密钥
- `选课工具/server/src/app.ts` — `createBaseApp`
- Fastify `inject` — `remoteAddress` 模拟本机/局域网来源

## 关键词

### 用例分组

- CRUD 与 resolve
- 404 / 400 / 422
- 非回环 403 与回环白名单

## 被依赖

<!-- 无已知消费者 -->
