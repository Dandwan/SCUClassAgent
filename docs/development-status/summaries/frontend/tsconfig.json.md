# frontend/tsconfig.json

## 功能

前端 TypeScript 解决方案配置：自身不含源文件，通过 `references` 组合 `tsconfig.app.json`（应用源码）与 `tsconfig.node.json`（Vite 配置），供 `tsc -b` 构建时统一调度。

## 关键词

### 配置

- `references` — `tsconfig.app.json`、`tsconfig.node.json`

## 被依赖

<!-- 无已知消费者 -->

