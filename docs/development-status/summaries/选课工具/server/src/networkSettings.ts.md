# 选课工具/server/src/networkSettings.ts

## 功能

应用级网络设置（局域网访问开关，任务 012 s10）：

- 持久化到 `APP_SETTINGS_FILE`（默认 `~/.config/scu-course-tool/app.json`），结构为 `{ "lanAccess": boolean }`，默认关闭；缺失或非法值一律按关闭处理，且不改写原文件。
- `hostForLanAccess()` 把开关映射为监听地址（开启 `0.0.0.0`，关闭 `127.0.0.1`）；`lanAccessForHost()` 反向判断。
- `rebindListeningHost(server, host)` 在同一端口重绑：只关闭监听句柄（保留当前请求连接），随后立即重新 `listen`；短暂 `EADDRINUSE` 最多重试 20 次，失败抛可读 `AppError`。
- `NetworkSettingsController` 用 `KeyedMutex` 串行化切换：值未变直接返回；先重绑目标地址，再原子持久化；任一步失败都尽力重绑回旧地址并抛可读错误（`expose=true`），保证开关与监听状态一致。
- 不直接依赖 Fastify，`rebind` 由应用装配层注入，便于测试使用桩函数。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — `appSettingsFile` 默认路径
- `选课工具/server/src/lib/json.ts` — `readJsonFileOr` / `writeJsonFileAtomic`
- `选课工具/server/src/lib/lock.ts` — `KeyedMutex` 串行化
- `选课工具/server/src/lib/errors.ts` — `AppError` / `errorMessage`
- `node:net` — `AddressInfo` 类型

### 被导入

- `选课工具/server/src/routers/settings.ts` — 路由控制器与存储
- `选课工具/server/src/index.ts` — 启动时按持久化开关决定监听地址
- `选课工具/server/tests/routers.settings.test.ts` — 默认值、切换、回滚与 422 用例
- `选课工具/server/tests/app.assembly.test.ts` — 注入桩控制器

## 关键词

### 导出

- 常量 `LOCAL_HOST` / `LAN_HOST` / `DEFAULT_NETWORK_SETTINGS`
- 类型 `NetworkSettings` / `RelistenableServer` / `NetworkSettingsControllerOptions`
- `normalizeNetworkSettings(value)`
- `NetworkSettingsStore` — `read()` / `write()` / `path`
- `hostForLanAccess(lanAccess)` / `lanAccessForHost(host)`
- `rebindListeningHost(server, host)`
- `NetworkSettingsController` — `create()` / `get()` / `setLanAccess(lanAccess)`

## 被依赖

<!-- 无已知消费者 -->

