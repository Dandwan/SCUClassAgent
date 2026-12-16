# 选课工具/server/vitest.config.ts

## 功能

server 的 Vitest 配置：Node 环境、仅收集 `tests/**/*.test.ts`、关闭全局 API（显式导入 `describe/it/expect`），并在每个用例前恢复/清理 mock。

## 关系

### 被依赖

- `选课工具/server/tests/*.test.ts` — 由 Vitest 按此配置发现与执行

## 关键词

### 配置

- `include` — `tests/**/*.test.ts`
- `environment` — `node`
- `restoreMocks` / `clearMocks` — 用例隔离

## 被依赖

<!-- 无已知消费者 -->

