# 019 实现报告 — 内置评价库安装选项与安装包构建

## 实现

- 后端：新建 `builtinRatings.ts`，读取 `<dataDir>/builtin-ratings.json`（缺失默认开启）；首次启动无评价数据时自动导入并写 `done=true`；失败只记日志、不阻塞启动。`StartServerOptions` 新增 `builtinRatingsZip`，配置支持 `BUILTIN_RATINGS_ZIP`。
- 桌面/安装器：`installer.nsh` 在 Windows 安装向导新增复选框（默认勾选），`customInstall` 写 marker；`prepare.mjs` 复制内置 zip 到 `build/ratings/`；`main.ts` 传入路径；`electron-builder.yml` 引入 NSIS include。
- 评价数据不进入仓库与源码同步，只进入构建产物。

## 验证

- 服务端 48 个测试文件、701 个用例通过；typecheck 通过；desktop build/typecheck 通过；前端 build/lint 通过。
- 真实评价库冒烟：首次自动导入 2852 teachers / 2033 courses / 12940 evaluations；二次调用不重复；删除评价库后不自动恢复；marker 为 `{autoImport:true,done:true}`。
- `prepare.mjs` 已生成 `desktop/build/ratings/builtin-ratings.zip`（3.0 MB）。

## 构建

（见提交后的补充记录）
