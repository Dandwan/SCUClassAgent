# frontend/tsconfig.node.json

## 功能

前端 Node 侧 TypeScript 工程配置：目标 ES2023、Node 类型、`module: nodenext`，`noEmit`，启用未使用变量/参数与 switch 穿透检查；仅包含 `vite.config.ts`，供构建配置的类型检查使用。

## 关键词

### 配置

- `include: ["vite.config.ts"]` — 仅构建配置文件
- `module: nodenext`、`types: ["node"]`

## 被依赖

<!-- 无已知消费者 -->

