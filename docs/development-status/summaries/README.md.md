# `README.md`

## 功能

项目的门面与使用说明，排版参考 `The-Brotherhood-of-SCU/scu-plus` 的 README 风格。顶部为居中标题、副标题与 GitHub/Stars badges，配导航锚点；「界面预览」用 HTML 居中展示登录与概览截图；「功能亮点」分节展示选课页面、筛选、评分评价（含选课通免责说明）、模拟课表、每周数据与 AI 选课（明确 AI 只填模拟课表、不动真实选课）；「开源与下载」分为开源地址与下载地址，下载指向 GitHub Releases，当前仅列 Linux AppImage，Windows 安装包标注后续补充；「常见问题」用 `<details>` 折叠展示 Bug 反馈、概率准确性、提交成功说明与 AI API 来源；「开发」章节保留技术栈、目录结构、快速开始、检查/构建/打包、环境变量、运行数据、局域网与已知限制。

## 提供

- 参考同类项目风格的宣传页、功能截图与免责说明。
- 开源地址与 Release 下载入口。
- 开发、构建、打包、配置与运行数据说明。

## 调用 / 引用

- `docs/assets/screenshots/*.png` — 功能截图。
- `server/src/config.ts` — 环境变量与默认值来源。
- `desktop/electron-builder.yml` — 打包目标平台配置。
- `https://github.com/The-Brotherhood-of-SCU/scu-plus` — 排版参考。

## 被依赖

- `CLAUDE.md`

## 关键词

### 命令

- `npm run dev:server` / `dev:frontend` / `dev:desktop`
- `npm test` / `npm run typecheck` / `npm run build` / `npm run dist`

### 链接

- `https://github.com/Dandwan/SCUClassAgent`
- `https://github.com/Dandwan/SCUClassAgent/releases/latest`

### 数据目录

- `<dataDir>/plans`、`<dataDir>/courses`、`<dataDir>/ratings`、`<dataDir>/app.json`
