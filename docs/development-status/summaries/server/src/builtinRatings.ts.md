# server/src/builtinRatings.ts

## 功能

安装包内置评价库的自动导入（任务 019）：

- 标记文件 `<dataDir>/builtin-ratings.json`：`{ autoImport?: boolean, done?: boolean }`；文件缺失或损坏按 `autoImport=true` 处理。
- `autoImportBuiltinRatings({ zipPath?, dataDir?, store?, logger? })`：仅当 `autoImport !== false && done !== true && 评价库无数据 && zip 存在` 时调用 `RatingsStore.importZip`；成功后写 `{ autoImport:true, done:true }`；任何失败只记录日志并返回 false，不阻塞启动。
- `readBuiltinRatingsMarker` / `builtinRatingsMarkerPath` 供测试与状态读取。

## 关系

### 调用 / 引用

- `server/src/ratings/store.ts` — `getStore().status/importZip`
- `server/src/lib/json.ts` — 原子 JSON 读写
- `server/src/config.ts` — `dataDir` 与 `builtinRatingsZip`

### 被依赖

- `server/src/index.ts` — 启动后异步自动导入

## 关键词

### 安全

- 不写评价正文到日志 / 评价数据不进入项目目录

## 被依赖

<!-- 无已知消费者 -->

