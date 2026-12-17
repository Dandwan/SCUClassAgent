# 选课工具/server/src/dataDir.ts

## 功能

旧数据目录幂等迁移（任务 013 s1）。把旧 `~/.config/scu-course-tool`（`ai_master.key`、`ai_providers.json`、`ratings/`、`ratings.json`、`app.json`）与 `~/.cache/scu-course-tool`（`sessions/`、`plans/`、`courses/`）迁移到统一数据目录 `settings.dataDir`，保留相对目录结构。

- 目标已存在时跳过、不覆盖，源保持原样；
- 同一文件系统用 `rename`；遇 `EXDEV` 递归复制后删除源；
- 逐项容错：单项失败写入 `failed` 并记录日志，不影响其他条目与服务启动；
- 只移动固定清单中的条目，不删除旧目录中的未知文件与目录本身；
- 新旧目录相同（`SCU_DATA_DIR` 指向旧目录）时跳过迁移；
- 返回 `{ dataDir, migrated, skipped, failed }` 摘要，测试可注入旧路径与文件操作。

## 关系

### 调用 / 引用

- `选课工具/server/src/config.ts` — 默认 `settings.dataDir`
- `node:fs/promises` — `rename` / `cp` / `rm` / `lstat`
- `选课工具/server/src/lib/json.ts` — `ensureDir` / `isNodeError`
- `选课工具/server/src/lib/errors.ts` — `errorMessage`

### 被依赖

- `选课工具/server/src/index.ts` — `startServer()` 启动早期调用
- `选课工具/server/tests/dataDir.test.ts` — 平台解析、迁移幂等、EXDEV 与目标不覆盖用例

## 关键词

### 函数与类型

- `migrateLegacyData(options?)` — 返回迁移摘要
- `moveItemWithFallback(source, target, ops?)` — rename / EXDEV 复制回退
- `defaultLegacyConfigDir()` / `defaultLegacyCacheDir()`
- `MigrationLogger` / `LegacyMoveOps` / `MigrateLegacyDataOptions` / `MigrateLegacyDataResult`
- `LEGACY_CONFIG_ITEMS` / `LEGACY_CACHE_ITEMS`

## 被依赖

<!-- 无已知消费者 -->
