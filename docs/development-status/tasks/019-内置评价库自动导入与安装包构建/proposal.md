# 019 — 内置评价库（安装向导选项）与安装包构建

## §1 概述

Windows 安装向导新增「安装后自动导入内置评价库」复选框（默认勾选）。安装器把选择写入 `%APPDATA%\scu-course-tool\builtin-ratings.json`；应用首次启动读取该标记：勾选且本机无评价数据时自动导入并启用，未勾选则不导入；Linux/便携版无标记时默认自动导入。评价库 zip 随安装包分发但不进入 git。完成后构建 Linux 与 Windows 安装包，Windows 在 `ssh mypc` 原生构建并留在 mypc。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 评价库原始 zip **不得提交进仓库**（项目规范：评价数据只从项目外读取、不写入项目目录）。构建时由 `prepare.mjs` 复制进 `desktop/build/ratings/`（构建产物，不入库）。
- ⚠️ Windows 构建在 mypc，源码同步不含项目外 zip；必须单独传输 zip 并设置 `BUILTIN_RATINGS_ZIP`，否则 Windows 包没有内置数据。
- ⚠️ NSIS 自定义页面必须使用 electron-builder 支持的宏（`customPageAfterChangeDir` / `customInstall`）；变量需在顶层 `Var` 声明，页面选择要在 `customInstall` 读取，否则复选框状态丢失。
- ⚠️ 自动导入必须幂等：成功后写 `done=true`；用户删除评价库后不得自动恢复。导入失败不得阻塞服务启动。

## §2 触发停下报告的红线

- 若必须把评价数据提交到仓库才能构建，停下报告并改方案。
- 若 NSIS 自定义页面导致安装器构建失败且无法在现有 electron-builder 版本实现，停下报告并改为应用内设置页方案。
- 若 Windows 构建机缺少 Node/依赖或无法传输数据，记录遗留并报告，不交叉构建冒充原生。
- 代码量偏离估算 ≥30% 时逐文件核对并停下报告。

## §3 文件变更指导

### 将修改的文件

**P0 后端（s1）**

- 新建 `选课工具/server/src/builtinRatings.ts`：
  - 标记文件 `<dataDir>/builtin-ratings.json`：`{ autoImport?: boolean, done?: boolean }`；`autoImport` 缺失时默认 `true`；文件缺失也默认 `true`。
  - `readBuiltinRatingsChoice()`、`markBuiltinRatingsDone()`。
  - `autoImportBuiltinRatings(zipPath)`：`autoImport === true && done !== true && 评价库无数据 && zip 存在` → `ratings/store.importZip`，成功后写 `done=true`；失败只记录日志，不抛出。
- `选课工具/server/src/config.ts`：新增 `builtinRatingsZip`（`BUILTIN_RATINGS_ZIP`，默认空）。
- `选课工具/server/src/index.ts`：`StartServerOptions` 增加 `builtinRatingsZip`；在 listen 之后**异步**调用自动导入，失败只记日志。
- 测试：`tests/builtinRatings.test.ts`（标记默认/勾选/未勾选、首次导入、二次不重复、删除后不恢复、zip 缺失、导入失败不抛）。使用临时目录与合法小 zip 夹具，不联网。

**P0 桌面与 NSIS（s3）**

- 新建 `选课工具/desktop/installer.nsh`：
  - 顶层 `Var BuiltinRatingsChecked`。
  - `!macro customPageAfterChangeDir`：用 `nsDialogs` 创建复选框「安装后自动导入内置评价库（推荐）」，默认勾选，保存到 `$BuiltinRatingsChecked`。
  - `!macro customInstall`：写 `$APPDATA\scu-course-tool\builtin-ratings.json`，内容 `{"autoImport":true|false}`（安装界面未出现或变量未初始化时按默认 true）。
- `选课工具/desktop/scripts/prepare.mjs`：优先 `process.env.BUILTIN_RATINGS_ZIP`，否则查找项目外 `../../teacher-rating/data/xiaoyuanhelp/scu-teacher-ratings-*.zip`（取最新），复制为 `build/ratings/builtin-ratings.zip`；找不到打印清晰警告并继续。
- `选课工具/desktop/src/main.ts`：打包/开发态解析 `build/ratings/builtin-ratings.zip`，存在则 `startServer({ builtinRatingsZip })`。
- `选课工具/desktop/electron-builder.yml`：`files` 包含 `build/**/*`；`nsis.include: installer.nsh`。
- 更新 scope 内摘要；不改 knowledge/（由 s4 统一）。

**P1 文档与构建（s4）**

- `knowledge/规范.md`、`模块设计.md`、`背景.md`、`tasks/019-.../report.md`。
- 构建：
  - Linux：`cd 选课工具 && npm run dist`，确认包内 `build/ratings/builtin-ratings.zip`。
  - Windows：`ssh mypc` 同步源码（排除 node_modules/dist/release），单独传输 zip 并设置 `BUILTIN_RATINGS_ZIP`，执行 `npm ci` 与 `npm run dist`；产物留在 mypc，记录路径/大小与含内置库证据。

### 将创建的文件

- `server/src/builtinRatings.ts`、`server/tests/builtinRatings.test.ts`、`desktop/installer.nsh`；构建产物 `desktop/build/ratings/builtin-ratings.zip`（不入库）。

### 将删除的文件

- 无。

## §4 约束与注意事项

- 评价数据不进入 git、不进入源码同步；构建时复制、构建产物不入库。
- 安装向导未勾选时应用不自动导入；用户之后可通过设置页现有评价库导入功能手动导入。
- 标记文件读写失败按默认 true 处理但不阻塞；`done` 写入失败下次可重试。
- 不新增前端依赖；不改评价库格式、loader、现有导入/删除/启停语义。

## §5 代码量估计

| 文件 | 变化量 |
|------|--------|
| server/src/builtinRatings.ts（新） | +80 |
| server/src/config.ts | +6 |
| server/src/index.ts | +10 |
| server/tests/builtinRatings.test.ts（新） | +90 |
| desktop/installer.nsh（新） | +55 |
| desktop/scripts/prepare.mjs | +30 |
| desktop/src/main.ts | +15 |
| desktop/electron-builder.yml | +3 |
| 文档 | +70 |

合计：约 359 行。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 安装向导复选框默认勾选；未勾选时 marker 为 `autoImport:false`，应用不得导入。
- 自动导入幂等与失败降级；不阻塞启动。
- 构建缺少 zip 时明确警告，不能静默产出空内置包。
- Windows 包必须验证包含 `build/ratings/builtin-ratings.zip`。
- 不打印评价正文、本机绝对路径或 Key。

## §7 疑问

已确认：选项位于 Windows 安装程序（NSIS 安装向导），默认启用；不需要新增应用内开关。自动模式自主选择：标记文件 `builtin-ratings.json`、Linux/便携默认导入。

## §8 测试流程

1. `cd 选课工具/server && npm test && npm run typecheck`。
2. 本机冒烟：临时数据目录 + `BUILTIN_RATINGS_ZIP` 指向真实 zip，验证标记缺失默认导入、`autoImport:false` 不导入、二次启动不重复、删除后不恢复。
3. 构建：Linux `npm run dist`；Windows `ssh mypc` 原生构建；确认两包均含内置 zip；检查 NSIS 安装向导复选框默认勾选。
4. 提交由编排器 `sub_repo` 执行；不提交评价数据与构建产物。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 标记读取、自动导入、幂等；测试通过 | 停下报告 |
| s3 | NSIS 复选框、marker 写入、打包复制与路径传递 | 停下报告 |
| s4 | 全量测试、两平台原生构建、知识库与提交 | 记录环境阻塞并报告 |

## §9 提交约束

代码、测试、摘要、知识库与报告捆绑提交；不提交评价 zip、不提交构建产物。最终由 sub_repo 门禁提交。

## §10 实施者打勾 checklist

- [ ] NSIS 安装向导复选框默认勾选并写 marker
- [ ] 应用按 marker 自动导入/不导入
- [ ] 幂等、删除后不恢复、失败不阻塞启动
- [ ] 内置 zip 复制进构建产物且不入库
- [ ] Linux 与 Windows 原生构建均含内置库
- [ ] 测试、typecheck 通过
