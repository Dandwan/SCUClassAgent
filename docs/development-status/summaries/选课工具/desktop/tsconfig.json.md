# 选课工具/desktop/tsconfig.json

## 功能

桌面壳的 TypeScript 配置：继承根 `tsconfig.base.json`（strict + NodeNext/ESM），`types` 限定 `node`，`rootDir: src`，`outDir: dist`，`noEmit: false`；`include: src/**/*.ts`。仅编译 Electron 主进程，不包含 server 源码。

## 关系

### 调用 / 引用

- `选课工具/tsconfig.base.json` — 共享编译选项

### 被依赖

- `选课工具/desktop/package.json` — `build` / `typecheck` 使用本配置

## 被依赖

<!-- 无已知消费者 -->

