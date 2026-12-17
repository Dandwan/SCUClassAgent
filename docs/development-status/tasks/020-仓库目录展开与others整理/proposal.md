# 020 — 仓库目录展开与 others 整理

## §1 概述

把当前嵌套的 `选课工具/` 目录展开为仓库根，使 `SCUClass/` 本身就是选课工具项目根：`package.json`、`server/`、`frontend/`、`desktop/`、`README.md`、`CLAUDE.md` 等直接位于根目录。与选课无关的信息提取工具 `teacher-rating` 迁入 `others/teacher-rating/`，保留其独立 git 仓库并由主仓库忽略；9 张界面截图移入 `docs/assets/screenshots/`；旧历史归档 `选课工具/docs/development-status/archive/` 合并到根 `docs/development-status/archive/`。同步修正构建脚本路径、根 `.gitignore`、README、omd 子库路径与摘要/知识库中的路径引用。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **必须先改好根 `.gitignore` 再移动目录**：`others/teacher-rating/`（约 143M）、`node_modules/`（约 505M）、`desktop/build/`（约 5M）、`desktop/release/`（约 848M）都不得进入主仓库。移动后若忽略规则未生效，最终 `git add -A` 会把它们全部提交。
- ⚠️ **两份 `.gitignore` 合并成根一份**：根 `.gitignore` 当前只忽略 omd 运行时与 `teacher-rating/`；`选课工具/.gitignore`（未被 git 跟踪）含 `node_modules/`、`dist/`、`desktop/build/`、`desktop/release/`、`docs/development-status/.omd/`、`*.log` 等必要规则。合并遗漏会直接导致构建产物入库。
- ⚠️ **omd 子库路径必须更新**：摘要子库 `选课工具` 当前注册为 `选课工具/**`，展开后源码路径变为 `server/**` 等，不改会导致全部摘要失配、`docs_up_to_date` 失败。
- ⚠️ **`desktop/scripts/prepare.mjs` 的内置评价库路径会断**：现在从 `desktop/../..`（= 仓库根）找 `teacher-rating/data/xiaoyuanhelp/*.zip`；展开后 `desktop/..` 才是仓库根，而工具已移到 `others/teacher-rating`。
- ⚠️ **`teacher-rating` 是独立 git 仓库且有未提交改动**（README 修改、docs/scripts 未跟踪）：移动必须保留其 `.git` 与全部工作区文件，绝不能删除或重建。

## §2 触发停下报告的红线

- 若文件移动无法保留 git 历史（必须使用 `git mv`，而非删除后重新添加），停下报告。
- 若 `git status` 或暂存区出现 `others/teacher-rating/`、`node_modules/`、`desktop/build/`、`desktop/release/` 中任一内容，立即停止提交并修正忽略规则。
- 若更新 omd 子库配置存在删除权威摘要（`~/.omd/projects/<id>/summaries/选课工具/`）的风险，停下并改为只更新子库 `paths`，不得清空摘要。
- 若移动后 `teacher-rating/.git` 丢失或未提交改动丢失，停下报告。
- 若全量测试失败且原因与路径移动无关，停下报告，不借本次整理修改业务逻辑。
- 代码/配置改动量偏离估算 ≥30% 时逐项核对并停下报告。

## §3 文件变更指导

### P0 — s1：文件系统重排与忽略规则

**先完成，再动其他文件。**

- 根 `.gitignore`：合并两份规则，至少包含 `node_modules/`、`dist/`、`desktop/build/`、`desktop/release/`、`docs/development-status/.omd/`、`*.log`、`.DS_Store`、`选课工具.zip`、`.captcha_preview.png`、`.claude/scheduled_tasks.lock`；把 `teacher-rating/` 改为 `others/teacher-rating/`（不要忽略整个 `others/`，保留以后可跟踪其他内容）。
- 用 `git mv` 移动到根：
  - `选课工具/{package.json,package-lock.json,tsconfig.base.json,README.md,CLAUDE.md,server,frontend,desktop}` → 根同名位置；
  - `选课工具/docs/development-status/archive` → `docs/development-status/archive`。
- 用普通 `mv` 移动未跟踪内容：`选课工具/node_modules`、`选课工具/desktop/build`、`选课工具/desktop/release`（保持 `desktop/` 下相对位置）。
- `选课工具/.gitignore`：其规则已并入根 `.gitignore` 后删除该文件（或移动前删除，避免与根同名冲突）。
- `teacher-rating/` → `others/teacher-rating/`（整目录 `mv`，保留 `.git`、`data/`、`out/`、`scripts/`、未提交改动）。
- 9 张根目录截图（`数据.png`、`概览.png`、`模拟课标.png`、`登陆.png`、`筛选.png`、`评分.png`、`评论.png`、`选课页面.png`、`AI选课.png`）→ `docs/assets/screenshots/`，用 `git mv`。
- 删除空的 `选课工具/` 目录。
- 验收：`git status --short` 显示重命名；`git ls-files | sed 's#/.*##' | sort -u` 只剩 `server`、`frontend`、`desktop`、`docs` 与根文件；`git check-ignore -v` 覆盖上述四个产物目录。

### P0 — s2：代码与文档引用修正

- `desktop/scripts/prepare.mjs`：内置评价库查找改为从项目根出发，即 `resolve(projectDir, "others", "teacher-rating", "data", "xiaoyuanhelp")`（`projectDir` 已是 `desktop/..`）；保留 `BUILTIN_RATINGS_ZIP` 优先与找不到时警告。
- `README.md`：目录结构树去掉 `选课工具/` 顶层，改为根结构；快速开始删除 `cd 选课工具`；其余命令在根目录执行。
- `CLAUDE.md`：核对路径描述，改为「服务端在 `server/`，前端在 `frontend/`，桌面壳在 `desktop/`」并确认无需 `cd`。
- `docs/development-status/knowledge/{架构,模块设计,背景,规范}.md`：把「服务端在 `选课工具/server/`」「`cd 选课工具`」等路径前缀更新为展开后的路径；路径表述与源码迁移后的实际位置一致。
- `docs/development-status/summaries/选课工具/**`：批量把摘要正文中的 `选课工具/` 路径前缀替换为展开后的路径（摘要文件自身路径键不变，子库根变为项目根后相对路径仍匹配）。
- 不修改 `docs/development-status/tasks/001-019/` 历史文档中的旧路径：它们是历史事实。

### P1 — s3：omd 索引、验证与报告

- 更新子库 `选课工具` 的 `paths`：由 `选课工具/**` 改为 `server/**`、`frontend/**`、`desktop/**`、`package.json`、`package-lock.json`、`tsconfig.base.json`、`README.md`、`CLAUDE.md`、`.gitignore`。
  - 优先尝试 `omd summary sub-create`（同名覆盖）；若拒绝，备份后仅修改 `docs/development-status/.omd/index.json` 中的 `paths`，不得删除权威摘要。
  - 运行 `omd summary check --sub 选课工具` 与 `omd summary rebuild --sub 选课工具`。
- 全量验证：根目录 `npm install`（如 workspace 链接失效）、`npm test`、`npm run typecheck`、`npm run build`、`cd frontend && npm run lint`。
- 写 `tasks/020-仓库目录展开与others整理/report.md`：记录移动清单、忽略规则验证、子库更新方式、测试结果、遗留（`npm run dist` 未执行等）。

### 将修改的文件

- `.gitignore`、`package.json`（路径无需改，核对即可）、`README.md`、`CLAUDE.md`、`desktop/scripts/prepare.mjs`、`docs/development-status/knowledge/*.md`、`docs/development-status/summaries/选课工具/**`、任务 020 的 `report.md`。

### 将创建的文件

- `docs/assets/screenshots/`（目录）与 `others/teacher-rating/`（移动后的独立仓库）、`docs/development-status/archive/`（合并后的归档）。

### 将删除的文件

- 空的 `选课工具/` 目录与已被根 `.gitignore` 取代的 `选课工具/.gitignore`（内容先合并）。

## §4 约束与注意事项

- 只做目录与路径整理，不改业务逻辑、API、依赖版本、运行数据格式。
- 历史任务文档（tasks/001-019）保持原文，不批量改写路径。
- `docs/development-status/archive/` 合并后不改其内容。
- 主仓库不跟踪 `others/teacher-rating/`；该目录保留独立 `.git`，其内部未提交改动原样保留。
- 不提交 `node_modules/`、`dist/`、`desktop/build/`、`desktop/release/`、评价库 zip。
- 运行数据目录（`~/.local/share/scu-course-tool` 等）不受影响。

## §5 代码量估计

| 文件 | 变化量 |
|------|--------|
| `.gitignore` | +15 / -3 |
| `desktop/scripts/prepare.mjs` | +3 / -3 |
| `README.md` | +10 / -10 |
| `CLAUDE.md` | 0–3 |
| `knowledge/*.md` | +20 / -20 |
| `summaries/选课工具/**` 路径文本 | 约 100–200 行替换 |
| `report.md`（新） | +60 |

合计：约 220 行文本改动；文件移动不计行数。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐项核对并停下报告。

## §6 关键质量要求

- 所有被跟踪文件使用 `git mv`，`git status` 识别为 rename，`git log --follow` 可追溯历史。
- 忽略规则零误伤：`git check-ignore -v others/teacher-rating/x node_modules/x desktop/build/x desktop/release/x` 均命中。
- 摘要路径与源码一一对应；`omd summary check --sub 选课工具` 无问题。
- 根目录可直接执行 `npm test` / `npm run typecheck` / `npm run build`，无需 `cd 选课工具`。
- `prepare.mjs` 在根目录构建时能找到 `others/teacher-rating/data/xiaoyuanhelp/*.zip`，找不到时仍只警告不失败。
- 不打印或提交任何评价正文、账号密码、Cookie 或 Key。

## §7 疑问

已与用户确认：截图移入 `docs/assets/screenshots/`；`teacher-rating` 保留独立 git 仓库并放入 `others/`；历史归档合并到根 `docs/development-status/archive/`。无遗留模糊点。

## §8 测试流程

1. `git status --short`、`git diff --stat`：rename 识别与变更范围符合预期。
2. `git check-ignore -v others/teacher-rating/x node_modules/x desktop/build/x desktop/release/x`：全部命中。
3. `git log --follow --oneline server/src/index.ts`（及 1–2 个抽样文件）：历史连续。
4. 根目录 `npm install`（仅在 workspace 链接失效时）、`npm test`、`npm run typecheck`、`npm run build`、`cd frontend && npm run lint`。
5. `omd summary check --sub 选课工具`；必要时 `omd summary rebuild --sub 选课工具`。
6. 不执行 `npm run dist`（体积与耗时大）；在 report 中声明遗留。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 | 展开完成、rename 可识别、忽略规则生效 | 停下报告 |
| s2 | prepare.mjs/README/知识库/摘要路径与新结构一致 | 停下报告 |
| s3 | 子库 paths 更新、全量测试通过、report 完成、提交干净 | 记录环境阻塞并报告 |

## §9 提交约束

目录移动、`.gitignore`、引用修正、摘要/知识库、report 捆绑在同一提交内；不提交被忽略的构建产物、`node_modules` 与 `others/teacher-rating`。最终提交由 `sub_repo` 门禁执行。

## §10 实施者打勾 checklist

- [ ] 根 `.gitignore` 已合并两份规则并改为忽略 `others/teacher-rating/`
- [ ] `选课工具/*` 已用 `git mv` 展开到根
- [ ] `teacher-rating` 已移入 `others/` 且 `.git` 与未提交改动完整
- [ ] 截图已移入 `docs/assets/screenshots/`
- [ ] archive 已合并到根 `docs/development-status/archive/`
- [ ] `prepare.mjs`、README、CLAUDE.md、knowledge、summaries 路径已修正
- [ ] omd 子库 paths 已更新并通过 `summary check`
- [ ] 全量测试、typecheck、build、lint 通过
- [ ] `git status` 无 `others/teacher-rating`、node_modules、dist、build、release
