# 021 — README 宣传化改写与远端同步

## 改动

- `README.md`：按用户提供的宣传文案改写。顶部为「还没选好课？选课工具来助你」「3 分钟搞定预选」；功能亮点分节展示登录、概览、选课页面、排序筛选、评分评价（含选课通免责说明）、模拟课表、每周数据与 AI 选课（明确 AI 只填模拟课表、不动真实选课）；新增「开源与下载」与 FAQ（Bug 反馈、概率准确性、提交成功说明、AI API 来源）。README 下半部分保留技术栈、根目录结构、快速开始/检查/打包、功能清单、环境变量、运行数据、局域网与已知限制。
- 图片使用仓库内相对路径 `docs/assets/screenshots/*.png`（9 张）。
- `docs/development-status/summaries/README.md.md` 同步更新摘要描述。

## 远端同步

- 配置 `origin` 为 `https://github.com/Dandwan/SCUClassAgent.git`。
- 远端仓库已存在（public，默认分支 `main`），原先只有自动生成的 `Initial commit`（`README.md` 2 行），与本仓库无共同历史。
- 为本仓库设置 `http.proxy` / `https.proxy` 为 `http://127.0.0.1:7890`（仓库级，不影响其他仓库）。
- 使用 `git push --force-with-lease origin master:main` 推送，远端 `main` 更新到本地 `master`；远端仅有的自动生成 README 被覆盖，无用户内容丢失。

## 验证

- README 内图片路径与 `docs/assets/screenshots/` 实际文件名一致。
- 技术说明（安装、构建、打包、环境变量）保留，未丢失。
- 推送返回 `forced update`，远端 `main` 与本地一致。

## 风险与说明

- 后续 README 及其它文档提交需再次推送。
- 强制推送仅因远端存在与本仓库无关的自动初始化提交；如远端以后有他人提交，应先 fetch 合并，不再强制推送。
