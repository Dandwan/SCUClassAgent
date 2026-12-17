# desktop/electron-builder.yml

## 功能

electron-builder 打包配置（任务 012 s10）：

- `appId: com.dandwan.scucoursetool`，`productName: SCU Course Tool`，`executableName: scu-course-tool`；`asar: false`、`npmRebuild: false`（无原生模块）。
- 输出目录 `release/`，构建资源 `assets/`；`files` 包含 `dist/**/*`（桌面主进程）、`assets/**/*`、`build/**/*`（prepare 复制的 server 与 frontend 产物）与 `package.json`。
- Windows：NSIS（x64，可选安装目录、桌面快捷方式），图标 `assets/icon.ico`。
- macOS：dmg + zip（x64/arm64），图标 `assets/icon.icns`，分类 `public.app-category.education`。
- Linux：AppImage + deb（x64），图标 `assets/icons`，分类 Education，维护者与中文简介。
- 任务 014：显式声明 `electronVersion: 45.7.0`，与 `package.json` 中范围版本 `^45.7.0` 对应（electron-builder 要求精确版本）；构建产物输出到 `desktop/release/`，属构建产物，不进入版本库。Windows 产物需在 Windows 原生构建。

## 关系

### 调用 / 引用

- `desktop/package.json` — `package` 脚本调用 `electron-builder`
- `desktop/assets/*` — 平台图标
- `desktop/build/*` — 由 `scripts/prepare.mjs` 生成

## 关键词

### 目标平台

- Windows NSIS / macOS dmg+zip / Linux AppImage+deb

## 被依赖

- `README.md`

## 任务 019

- `nsis.include: installer.nsh`：Windows 安装向导提供「自动导入内置评价库」复选框（默认勾选）。
