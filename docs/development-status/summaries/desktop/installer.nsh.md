# desktop/installer.nsh

## 功能

electron-builder NSIS 安装向导自定义脚本（任务 019）：

- `customPageAfterChangeDir`：在“选择安装目录”后插入自定义页面，复选框「安装后自动导入内置评价库（推荐）」默认勾选。
- `customInstall`：把选择写入 `%APPDATA%\scu-course-tool\builtin-ratings.json`（`{"autoImport":true|false}`）；变量未初始化时默认 true。
- 应用启动读取该标记决定是否自动导入内置评价库。

## 关系

### 被依赖

- `desktop/electron-builder.yml` — `nsis.include`
- `server/src/builtinRatings.ts` — 读取同一标记文件

## 被依赖

<!-- 无已知消费者 -->

