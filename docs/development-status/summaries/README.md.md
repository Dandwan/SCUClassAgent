# `README.md`

## 功能

项目的门面与使用说明。顶部为宣传语「还没选好课？选课工具来助你」与「3 分钟搞定预选」，随后用 9 张界面截图展示登录、概览、选课页面、筛选、评分、评论、模拟课表、每周数据与 AI 选课；明确 AI 只填入模拟课表、不改动真实选课。中段为「开源与下载」（GitHub `Dandwan/SCUClassAgent`、可执行文件私聊）与 FAQ（Bug 反馈、中签概率与选课信息准确性、提交成功不等于已选上、AI API 需自行提供）。下半部分保留技术栈、根目录结构、快速开始/检查/打包、功能清单、环境变量表、运行数据、局域网访问与已知限制。

## 提供

- 宣传文案、功能截图与免责说明。
- 开发、构建、打包、配置与运行数据说明。

## 调用 / 引用

- `docs/assets/screenshots/*.png` — 功能截图。
- `server/src/config.ts` — 环境变量与默认值来源。
- `desktop/electron-builder.yml` — 打包目标平台配置。

## 被依赖

- `CLAUDE.md`

## 关键词

### 命令

- `npm run dev:server` / `dev:frontend` / `dev:desktop`
- `npm test` / `npm run typecheck` / `npm run build` / `npm run dist`

### 链接

- `https://github.com/Dandwan/SCUClassAgent`

### 数据目录

- `~/.cache/scu-course-tool/`：plans、sessions、courses
- `~/.config/scu-course-tool/`：ai_master.key、ai_providers.json、ratings、app.json
