# 选课工具/server/tests/routers.storage.test.ts

## 功能

本地数据管理路由的 Vitest 用例，全部使用临时目录并注入 spawn 桩：

- `GET /settings/storage` 返回 `dataDir`；
- 平台命令映射（`xdg-open`/`open`/`explorer`），open 成功后 unref；
- 文件管理器命令缺失返回可读 500；
- open/clear 从非回环地址访问返回 403；
- clear 删除目录内容、保留目录本身、符号链接指向的外部内容不受影响；
- 目录不存在时 clear 后自动重建；
- 目标不是目录时返回可读清空失败错误。

## 关系

### 调用 / 引用

- `选课工具/server/src/routers/storage.ts` — `storageRoutes` / `dataDirOpenCommand`
- `选课工具/server/src/app.ts` — `createBaseApp`
- Fastify `inject` — `remoteAddress` 模拟非本机来源

## 关键词

### 用例分组

- 路径返回 / 平台命令 / spawn 成功与失败
- 回环守卫 / 清空与重建 / 符号链接安全 / 可读错误

## 被依赖

<!-- 无已知消费者 -->
