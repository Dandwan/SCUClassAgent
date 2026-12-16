# 选课工具/desktop/scripts/prepare.mjs

## 功能

打包前置脚本（任务 012 s10）：把 `server/dist` 与 `frontend/dist` 复制到 `desktop/build/{server,frontend}`，供 electron-builder 以 `build/**/*` 打包进应用。

- 先校验两个源目录存在，缺失时提示先在项目根执行 `npm run build` 并以非零码退出；
- 清理旧 `build/` 后递归复制，路径基于脚本文件位置解析，不依赖 cwd。

## 关系

### 调用 / 引用

- `node:fs/promises` — `cp` / `rm` / `stat`
- `选课工具/server/dist`、`选课工具/frontend/dist` — 输入产物
- `选课工具/desktop/build` — 输出目录

### 被依赖

- `选课工具/desktop/package.json` — `prepare:package` 脚本

## 被依赖

<!-- 无已知消费者 -->

