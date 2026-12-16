# 选课工具/server/package.json

## 功能

Node 22 + TypeScript 的 server workspace 清单。运行时依赖：`fastify`、`@fastify/cookie`、`@fastify/multipart`、`@fastify/static`、`zod`、`cheerio`、`undici`、`fflate`；开发依赖：`typescript`、`tsx`、`vitest`、`@types/node`。无需要 node-gyp 的原生模块。

脚本：

- `dev` — `tsx watch src/index.ts`
- `build` — `tsc -p tsconfig.build.json`，输出 `dist/`
- `start` — `node dist/index.js`
- `test` / `test:watch` — Vitest
- `typecheck` — `tsc --noEmit -p tsconfig.json`

## 关系

### 被依赖

- `选课工具/package.json` — 通过 npm workspaces 调用本 workspace 脚本

## 关键词

### 依赖

- `fastify` — HTTP 框架
- `@fastify/cookie` — 签名 cookie（后续代理会话）
- `@fastify/multipart` / `@fastify/static` — 评价库导入与前端静态资源
- `zod` — 契约模型与校验
- `cheerio` — 教务 HTML 解析
- `undici` — 教务 HTTP 访问
- `fflate` — 纯 JS zip 读取

## 被依赖

<!-- 无已知消费者 -->

