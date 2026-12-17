# server/src/index.ts

## 功能

独立启动入口与可复用启动函数（任务 012 s10 完成），供 CLI 与 Electron 主进程共用：

- `resolveListenHost()`：显式 `HOST` 优先；否则读取 `APP_SETTINGS_FILE` 的局域网开关决定 `0.0.0.0` / `127.0.0.1`，读取失败回退 `settings.host`。
- `startServer({host?, port?, logger?, staticDir?})`：服务启动早期先调用 `migrateLegacyData()` 把旧 `~/.config` / `~/.cache` 数据幂等迁移到统一目录（失败只记录日志，不阻塞启动）；随后 `createApp`、注册 5 分钟会话清理定时器（`unref`，`onClose` 清理）、监听 HOST/PORT（默认 127.0.0.1:8000）；监听失败关闭应用并抛错；监听成功后异步做启动 Cookie 验证（失败不阻塞）。
- `stopServer(app)`：`app.close()`（触发路由 `onClose`，停止抢课任务等）并关闭 undici Agent。
- CLI：入口自检 `process.argv[1]` 与 `import.meta.url`，打印实际地址，SIGINT/SIGTERM 优雅关闭；忽略 `unhandledRejection` 仅记录日志，避免常驻服务被意外终止。

## 关系

### 调用 / 引用

- `server/src/app.ts` — createApp
- `server/src/config.ts` — HOST/PORT/DEBUG/appSettingsFile
- `server/src/dataDir.ts` — `migrateLegacyData` 启动早期旧数据迁移
- `server/src/networkSettings.ts` — `NetworkSettingsStore` / `hostForLanAccess`
- `server/src/lib/http.ts` — closeHttpAgents
- `server/src/proxy/session.ts` — `clientManager` 清理与启动验证

### 被依赖

- `desktop/src/main.ts` — 内嵌启动/关闭服务

## 关键词

### 函数

- `resolveListenHost()` / `startServer(options?)` / `stopServer(app)` / `main()`
- 类型 `StartServerOptions` — `host?` / `port?` / `logger?` / `staticDir?`

## 被依赖

<!-- 无已知消费者 -->

## 任务 019

- `StartServerOptions` 新增 `builtinRatingsZip`；listen 后异步调用 `autoImportBuiltinRatings`，失败只记日志，不阻塞启动。
