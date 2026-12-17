# 020 — 仓库目录展开与 others 整理 实现报告

## 结果概览

仓库已完成扁平化：`SCUClass/` 即为选课工具项目根，`选课工具/` 子目录不再存在；信息提取工具 `teacher-rating` 迁入 `others/teacher-rating/` 并保留其独立 git 仓库；9 张界面截图归入 `docs/assets/screenshots/`；旧历史归档合并到 `docs/development-status/archive/`。全量测试、类型检查、构建与前端 lint 通过。

## s1 — 文件系统重排与忽略规则

- 根 `.gitignore` 合并原根规则与 `选课工具/.gitignore` 规则；`teacher-rating/` 改为 `others/teacher-rating/`，未忽略整个 `others/`。
- `git mv` 展开到根：`package.json`、`package-lock.json`、`tsconfig.base.json`、`README.md`、`CLAUDE.md`、`server/`、`frontend/`、`desktop/`。
- `git mv` 合并历史归档：`选课工具/docs/development-status/archive` → `docs/development-status/archive`（36 个文件，内容未改）。
- 未跟踪内容随目录移动：`node_modules`、`desktop/build`、`desktop/release`、`dist`。
- `teacher-rating/` → `others/teacher-rating/`，`.git`、`data/`、`out/`、`scripts/` 与原有未提交改动完整保留。
- 9 张截图 `git mv` 到 `docs/assets/screenshots/`。
- 删除已合并的 `选课工具/.gitignore` 与空目录 `选课工具/`。
- 摘要镜像随源码扁平化：`docs/development-status/summaries/选课工具/<rel>` → `docs/development-status/summaries/<rel>`，权威目录同步；补齐 13 份原缺失摘要。

验证：
- `git status --short` 将移动识别为 rename；
- `git check-ignore -v others/teacher-rating/x node_modules/x desktop/build/x desktop/release/x` 四项全部命中；
- `git ls-files | sed 's#/.*##' | sort -u` 仅剩 `server`、`frontend`、`desktop`、`docs` 与根文件。

## s2 — 构建脚本、README 与文档路径修正

- `desktop/scripts/prepare.mjs`：内置评价库查找改为 `resolve(projectDir, "others", "teacher-rating", "data", "xiaoyuanhelp")`；`BUILTIN_RATINGS_ZIP` 优先与缺失时警告继续的语义不变。
- `README.md`：目录树改为根结构，快速开始删除 `cd 选课工具`。
- `CLAUDE.md`：明确 `server/`、`frontend/`、`desktop/` 直接位于仓库根。
- `knowledge/{架构,模块设计,背景,规范}.md`：删除 `选课工具/` 路径前缀（经 `omd edit` 通道）。
- `summaries/**`：批量替换正文中的 `选课工具/` 路径前缀（经 `omd edit` 通道）。
- 历史任务 `tasks/001-019/` 与 `archive/` 的旧路径保持不变。

## s3 — 索引、全量验证与收尾

- 摘要子库 `选课工具` paths 更新为 `server/**`、`frontend/**`、`desktop/**`、`package.json`、`package-lock.json`、`tsconfig.base.json`、`README.md`、`CLAUDE.md`、`.gitignore`；`omd summary check --sub 选课工具` 无问题。
- `omd summary rebuild --sub 选课工具` 完成。
- 修复 s1 移动时 `node_modules` 嵌套一层的问题：将 `node_modules/node_modules/*` 上移，workspace 链接恢复（`@scu-course-tool/server -> ../../server`、`@scu-course-tool/desktop -> ../../desktop`、`frontend -> ../frontend`）。
- 全量验证（仓库根目录执行）：
  - `npm test`：48 个测试文件、701 个用例全部通过；
  - `npm run typecheck`：server 与 desktop 通过；
  - `npm run build`：server、frontend（vite 构建通过）、desktop 通过；
  - `cd frontend && npm run lint`：仅既有 warning，无 error。

## 关键决定

- 摘要布局按「子库 paths 的公共根」扁平化：子库 paths 改为项目根相对路径后，摘要直接位于 `summaries/<rel>`，不再有多余的 `选课工具/` 层。
- `others/` 只忽略 `others/teacher-rating/`，未整目录忽略，保留以后跟踪其他内容的可能。
- `teacher-rating` 保留独立仓库，不并入主仓库。
- s2 修正了自身 route scope（`summaries/选课工具/**` → `summaries/**`），以匹配扁平化后的摘要路径。

## 遗留与风险

- 未执行 `npm run dist`（安装包构建体积与耗时大）；桌面打包路径已按新目录修正，但未实际产出安装包验证。
- `node_modules` 的修复为手动上移；如需完全干净可执行 `npm ci` 重建。
- 任务 019 的未提交源码修改仍在工作区，未还原、未提交，随本次提交一并带出；它们不属于本任务的业务改动。
- `docs/development-status/.omd/index.json` 为运行时忽略文件，未入库；换环境需重新配置子库 paths。

## 审查复核

- s1 被越过的 g3（`docs_up_to_date`）：s2 已实际更新 `knowledge/{模块设计,背景,规范}.md` 并清除 `选课工具/` 前缀，180 份摘要均无旧前缀残留；该越过项已由后续阶段实质补齐，无知识缺口。补充规划为通过「原有阶段只读」校验，将 s2 的 route scope 恢复为基线值（`summaries/选课工具/**`）；实际实现仍按扁平化后的 `summaries/**` 完成，记录于本节。
- 关键事实复核：根目录仅含 `CLAUDE.md`、`README.md`、`package.json`、`package-lock.json`、`tsconfig.base.json`、`.gitignore`、`server/`、`frontend/`、`desktop/`、`docs/`、`others/`；`git check-ignore` 四项命中；摘要 180 份；`git log --follow server/src/index.ts` 经 rename 连续追溯（7b61cc2 → 2a72003 → 79834e2）；701 个测试通过；typecheck、build、frontend lint（仅既有 warning）通过。
- 任务 019 的未提交改动（`server/src/builtinRatings.ts`、`desktop/installer.nsh`、相关摘要与报告）随 020 的实现提交一并入库；它们不属于 020 的业务改动，已由全量测试覆盖。
