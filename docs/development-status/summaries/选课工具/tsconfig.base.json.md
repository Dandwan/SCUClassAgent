# 选课工具/tsconfig.base.json

## 功能

server 与后续 desktop 共用的 TypeScript 基线配置。目标 `ES2022`、模块与模块解析均为 `NodeNext`（ESM），启用 `strict`、`esModuleInterop`、`skipLibCheck`、`resolveJsonModule`、`isolatedModules`、`sourceMap`，并开启 `moduleDetection: force` 与 `noFallthroughCasesInSwitch`。不包含 emit 相关路径，由各子项目自行覆盖。

## 关系

### 被依赖

- `选课工具/server/tsconfig.json` — 继承此基线并开启 `noEmit` 做类型检查
- `选课工具/server/tsconfig.build.json` — 继承后改为输出 `dist`

## 关键词

### 配置

- `module` / `moduleResolution` — `NodeNext`，相对导入需带 `.js` 扩展名
- `target` / `lib` — `ES2022` / `ES2023`
- `strict` — 开启严格模式

## 被依赖

<!-- 无已知消费者 -->

