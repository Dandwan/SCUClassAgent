# 选课工具/server/tests/app.assembly.test.ts

## 功能

`createApp()` 完整装配的 Vitest 用例（Fastify `inject`，任务 012 s10），静态目录与设置文件均使用系统临时目录：

- 健康检查 `/api/health` 优先于透明代理；
- 未知 `/api/*` 返回 JSON 404「接口不存在」，且不触发教务转发；
- `/assets/*`、`/favicon.svg` 与 SPA 白名单（`/`、`/login`）返回前端产物；
- 路径穿越（`/assets/%2e%2e%2fsecret.txt`）返回 404；
- 其余非 API 路径经注入的 mock 会话客户端透明转发，保留查询串与方法；
- 关闭透明代理后未知非 API 路径返回 JSON 404。

## 关系

### 调用 / 引用

- `选课工具/server/src/app.ts` — `createApp`
- `选课工具/server/src/networkSettings.ts` — 注入桩控制器
- `选课工具/server/src/proxy/session.ts` — `JwSessionClient` 类型（mock）

## 关键词

### 用例分组

- 优先级（API → 静态 → 代理）/ 静态资源 / 路径穿越 / 透明代理 / 代理关闭

## 被依赖

<!-- 无已知消费者 -->

