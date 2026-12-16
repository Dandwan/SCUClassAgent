# 选课工具/server/tsconfig.build.json

## 功能

server 的构建配置。继承 `tsconfig.json`，把 `noEmit` 改为 false，`rootDir` 设为 `src`、`outDir` 设为 `dist`，仅包含 `src/**/*.ts` 并排除 tests 与 vitest 配置。`tsc -p tsconfig.build.json` 输出可被 Node 直接运行的 ESM JavaScript。

## 关系

### 调用 / 引用

- `选课工具/server/tsconfig.json` — 继承类型检查配置

## 关键词

### 配置

- `rootDir` / `outDir` — `src` → `dist`
- `exclude` — tests、vitest.config.ts

## 被依赖

<!-- 无已知消费者 -->

