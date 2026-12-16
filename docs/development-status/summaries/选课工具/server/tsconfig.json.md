# 选课工具/server/tsconfig.json

## 功能

server 的类型检查配置。继承根 `tsconfig.base.json`，启用 `types: ["node"]` 与 `noEmit: true`，包含 `src/**/*.ts`、`tests/**/*.ts` 与 `vitest.config.ts`。用于 `npm run typecheck`，不产生构建产物。

## 关系

### 调用 / 引用

- `选课工具/tsconfig.base.json` — 继承公共编译选项

### 被依赖

- `选课工具/server/tsconfig.build.json` — 继承本配置后改为 emit

## 关键词

### 配置

- `include` — src、tests、vitest 配置
- `noEmit` — 仅类型检查

## 被依赖

<!-- 无已知消费者 -->

