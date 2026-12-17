# desktop/scripts/prepare.mjs

## 功能

打包前置脚本（任务 012 s10）：把 `server/dist` 与 `frontend/dist` 复制到 `desktop/build/{server,frontend}`，供 electron-builder 以 `build/**/*` 打包进应用。

- 先校验两个源目录存在，缺失时提示先在项目根执行 `npm run build` 并以非零码退出；
- 清理旧 `build/` 后递归复制，路径基于脚本文件位置解析，不依赖 cwd。

## 关系

### 调用 / 引用

- `node:fs/promises` — `cp` / `rm` / `stat`
- `server/dist`、`frontend/dist` — 输入产物
- `desktop/build` — 输出目录

### 被依赖

- `desktop/package.json` — `prepare:package` 脚本

## 被依赖

<!-- 无已知消费者 -->

## 任务 019

- 复制内置评价库：优先 `BUILTIN_RATINGS_ZIP`，否则查找 `others/teacher-rating/data/xiaoyuanhelp/scu-teacher-ratings-*.zip` 取最新，复制为 `build/ratings/builtin-ratings.zip`；缺失时警告并继续（不进入仓库）。
