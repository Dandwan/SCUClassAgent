# 选课工具/server/src/routers/storage.ts

## 功能

本地数据管理路由（任务 013 s1），挂载在 `/api` 前缀下：

- `GET /settings/storage` → `{ dataDir }`；
- `POST /settings/storage/open` → 调用平台文件管理器（Linux `xdg-open`、macOS `open`、Windows `explorer`）打开数据目录，命令缺失返回可读 500；
- `POST /settings/storage/clear` → 删除数据目录下全部直接子项并保留目录本身，返回 `{ cleared: true, restartRequired: true }`，提示需重启应用。

open/clear 通过 `preHandler` 仅允许回环地址。清空只操作 `dataDir` 的直接子项，符号链接只删除链接本身、不跟随到目录外；失败返回可读中文错误。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 默认 `settings.dataDir`
- `选课工具/server/src/lib/loopback.ts` — `assertLoopbackAddress`
- `选课工具/server/src/lib/json.ts` — `ensureDir` / `isNodeError`
- `node:child_process` — `spawn`；`node:fs/promises` — `readdir` / `rm` / `unlink`

### 被依赖

- `选课工具/server/src/app.ts` — 以 `/api` 前缀注册
- `选课工具/server/tests/routers.storage.test.ts` — 路径、open/clear 回环守卫与错误用例

## 关键词

### 导出

- `storageRoutes` — `FastifyPluginAsync<StorageRoutesOptions>`
- `dataDirOpenCommand(platform?)` — 平台命令映射
- 类型 `StorageRoutesOptions`（`dataDir?` / `spawn?` / `platform?`）、`SpawnFn`、`SpawnedProcess`

## 被依赖

<!-- 无已知消费者 -->
