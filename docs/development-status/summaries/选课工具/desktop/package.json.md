# 选课工具/desktop/package.json

## 功能

Electron 桌面壳 workspace 清单（任务 012 s10）：

- `main` 指向 `dist/main.js`；`type: module`；`engines.node >= 22`。
- 脚本：`build`（`tsc -p tsconfig.json`）、`typecheck`（`tsc --noEmit`）、`start`（`electron .`）、`dev`（构建后启动）、`prepare:package`（复制 server/frontend 产物到 `build/`）、`package`（prepare 后 `electron-builder`）。
- 生产依赖与服务端保持一致（fastify、@fastify/*、cheerio、fflate、undici、zod），供打包内置服务使用；开发依赖 electron、electron-builder、typescript、@types/node；无原生模块。
- 任务 014：新增 `homepage`（打包元数据）；workspace 根 `选课工具/package.json` 的 `dist` 脚本依次构建 server/frontend/desktop 后调用本 workspace 的 `package`，最终产物在 `desktop/release/`，不入库。

## 关系

### 被依赖

- `选课工具/package.json` — npm workspaces 成员，根 `build` / `typecheck` / `dist` 调用本 workspace

## 关键词

### 脚本

- `build` / `typecheck` / `start` / `dev` / `prepare:package` / `package`

### 依赖

- `electron` / `electron-builder` — 桌面运行时与打包
- `fastify` 等 — 内嵌服务（打包后 `build/server` 依赖此声明）

## 被依赖

<!-- 无已知消费者 -->

