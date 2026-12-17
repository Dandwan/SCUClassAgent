# desktop/src/main.ts

## 功能

Electron 主进程（任务 012 s10），不创建 BrowserWindow：

- 单实例锁：拿不到锁直接退出；首实例收到 `second-instance` 时再次用系统浏览器打开 WebUI；
- 复用 `server` 的 `startServer` / `stopServer` 内嵌启动 Fastify 服务；默认端口 8000，`EADDRINUSE` 时顺序尝试 8000–8009，并在托盘提示与日志中给出实际地址 `http://127.0.0.1:<port>`；
- 路径解析：开发态读 `../server/dist/index.js` 与 `../frontend/dist`；打包态读 `app.getAppPath()/build/server/index.js` 与 `build/frontend`；
- 系统托盘 `Tray` 使用 `assets/tray.png`（macOS 设为模板图），右键菜单「打开 WebUI」「退出」；
- `isLocalHttpUrl()` 仅允许 `http(s)` 且主机为 `127.0.0.1` / `localhost` / `::1`；「打开 WebUI」用 `shell.openExternal`；
- 「退出」先 `stopServer` 关闭服务、销毁托盘，再 `app.exit`；启动异常弹错误框并退出；
- macOS `app.dock?.hide()`；不实现开机自启与自动更新；未捕获启动错误统一提示需先执行 `npm run build`。

## 关系

### 调用 / 引用

- `electron` — `app` / `Tray` / `Menu` / `nativeImage` / `shell` / `dialog`
- `server/dist/index.js`（开发态）或 `build/server/index.js`（打包态）— `startServer` / `stopServer`
- `desktop/assets/tray.png` — 托盘图标

### 被依赖

- `desktop/package.json` — `main: dist/main.js`（`tsc` 编译本文件）

## 关键词

### 函数

- `isLocalHttpUrl(value)` — 本机 http URL 白名单（导出便于审查）
- `bootServer()` — 端口顺序尝试后返回实例与端口
- `buildTray(port)` — 创建托盘与菜单
- `openWebUi()` / `shutdown(code)` / `bootstrap()` / `handleStartupError(error)`

## 任务 013 s2（默认打开 WebUI）

- `bootstrap()` 在服务启动成功并创建托盘后调用 `openWebUi()`；`second-instance` 在首实例内也调用 `openWebUi()`。
- 打开失败只 `console.error` 记录，不影响托盘常驻与内嵌服务；`openWebUi()` 仍只允许本机 http URL。

## 被依赖

<!-- 无已知消费者 -->

## 任务 019

- 打包态解析 `build/ratings/builtin-ratings.zip`，存在则通过 `startServer({ builtinRatingsZip })` 传入，由服务端自动导入。
