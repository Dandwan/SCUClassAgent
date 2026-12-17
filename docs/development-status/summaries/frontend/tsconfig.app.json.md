# frontend/tsconfig.app.json

## 功能

前端应用代码的 TypeScript 工程配置：目标 ES2023、包含 DOM 库，`moduleResolution: bundler`、`noEmit`、`jsx: react-jsx`，启用 `noUnusedLocals`/`noUnusedParameters`/`noFallthroughCasesInSwitch` 等检查；`include` 仅 `src`。由 `tsconfig.json` 以 project references 引用。

## 关键词

### 配置

- `include: ["src"]` — 应用源码范围
- `noEmit: true`、`jsx: react-jsx`、`moduleResolution: bundler`

## 被依赖

<!-- 无已知消费者 -->

