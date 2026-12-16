# 选课工具/package.json

## 功能

选课工具的根 npm workspaces 清单（任务 012 s10 起包含 `frontend`、`server`、`desktop`），统一提供开发、构建、测试、类型检查与打包入口：

- `dev:server` / `dev:frontend`：分别转发到各 workspace 的 dev 脚本；
- `dev:desktop`：先全量构建再启动 Electron；
- `build`：依次构建 server、frontend、desktop；
- `test`：运行 server 的 Vitest；
- `typecheck`：运行 server 与 desktop 的 `tsc --noEmit`；
- `dist`：构建后调用 desktop 的 `package` 产出安装包。

根 `engines.node >= 22`。前端原有脚本与依赖保持不变。

## 关系

### 被依赖

<!-- 无已知消费者 -->

## 关键词

### 脚本

- `dev:server` / `dev:frontend` / `dev:desktop`
- `build` — server → frontend → desktop
- `test` — server Vitest
- `typecheck` — server + desktop
- `dist` — 构建并打包桌面应用

## 被依赖

<!-- 无已知消费者 -->

