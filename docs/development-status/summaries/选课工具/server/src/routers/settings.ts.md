# 选课工具/server/src/routers/settings.ts

## 功能

应用设置路由（任务 012 s10），挂载在 `/api` 前缀下：

- `GET /settings/network` 返回 `{ lanAccess: boolean }`（裸对象，与前端契约一致，不套 `{success,data}`）。
- `PUT /settings/network` 用 zod 校验 `{ lanAccess: boolean }`，非法请求体经统一错误处理器返回 422 `{success:false,error:"请求参数校验失败：…"}`；合法请求交给 `NetworkSettingsController.setLanAccess()` 完成重绑与持久化。
- 控制器与存储可注入（测试用桩 `rebind`），缺省时按 `APP_SETTINGS_FILE` 创建 `NetworkSettingsStore`，重绑函数指向当前 Fastify `server` 实例的 `rebindListeningHost`。

## 关系

### 调用 / 引用

- `选课工具/server/src/networkSettings.ts` — `NetworkSettingsController` / `NetworkSettingsStore` / `rebindListeningHost`
- `zod` — 请求体校验
- `fastify` — `FastifyPluginAsync`

### 被导入

- `选课工具/server/src/app.ts` — `createApp()` 以 `/api` 前缀注册
- `选课工具/server/tests/routers.settings.test.ts` — 路由用例

## 关键词

### 导出

- `settingsRoutes` — `FastifyPluginAsync<SettingsRoutesOptions>`
- 类型 `SettingsRoutesOptions` — `controller?` / `store?` / `rebind?` / `appSettingsFile?`

## 被依赖

<!-- 无已知消费者 -->

