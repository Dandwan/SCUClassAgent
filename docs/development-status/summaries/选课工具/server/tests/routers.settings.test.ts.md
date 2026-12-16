# 选课工具/server/tests/routers.settings.test.ts

## 功能

`routers/settings.ts` 与 `networkSettings.ts` 的 Vitest 用例（任务 012 s10），设置文件使用系统临时目录：

- `normalizeNetworkSettings`：缺失/非布尔/数组一律关闭，保留布尔值；
- 默认关闭；PUT 开启时持久化 `{lanAccess:true}` 并重绑 `0.0.0.0`，GET 读回开启；
- 已开启时 PUT 关闭重绑回 `127.0.0.1`；
- 值未变化时不触发重绑；
- 重绑失败返回 500 可读错误（含目标地址与原因），回滚调用旧地址，内存状态与文件均保持原值；
- 非法请求体（`lanAccess:"yes"`）返回 422。

## 关系

### 调用 / 引用

- `选课工具/server/src/app.ts` — `createBaseApp`
- `选课工具/server/src/routers/settings.ts` — `settingsRoutes`
- `选课工具/server/src/networkSettings.ts` — 控制器、存储与规范化

## 关键词

### 用例分组

- 规范化 / 默认值与持久化 / 关闭重绑 / 幂等 / 失败回滚 / 422

## 被依赖

<!-- 无已知消费者 -->

