# `README.md`

## 功能

项目的使用说明文档。介绍全 TypeScript 架构（Node 22 + Fastify 服务端、React 19 + Vite 前端、Electron 托盘壳）、根目录结构（`server/`、`frontend/`、`desktop/`、`docs/`、`others/`）、快速开始（仓库根直接 `npm install`、`npm run dev:server` / `dev:frontend` / `dev:desktop`）、检查与构建（`test` / `typecheck` / `build` / `lint`）、`npm run dist` 三平台打包与限制、完整环境变量表、运行数据目录、局域网访问开关与升级后需重新登录的说明。

## 提供

- 开发、构建、打包与打包平台限制说明。
- 环境变量、数据目录与运行数据兼容说明。

## 调用 / 引用

- `server/src/config.ts` — 环境变量与默认值来源。
- `desktop/electron-builder.yml` — 打包目标平台配置。

## 被依赖

- `CLAUDE.md`

## 关键词

### 命令

- `npm run dev:server` / `dev:frontend` / `dev:desktop`
- `npm test` / `npm run typecheck` / `npm run build` / `npm run dist`

### 数据目录

- `~/.cache/scu-course-tool/`：plans、sessions、courses
- `~/.config/scu-course-tool/`：ai_master.key、ai_providers.json、ratings、app.json
