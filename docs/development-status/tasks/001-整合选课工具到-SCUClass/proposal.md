# 001 — 整合选课工具到 SCUClass

## §1 概述

把临时目录 `~/Localsend/选课/选课工具` 中的 SCU 选课 Web 工具迁移到 `/home/dandwan/Projects/SCUClass/选课工具/`，保留源目录作为对照副本，并在新项目根建立 Git 仓库、以迁移后的完整状态做实现提交（规划产出在规划收尾先行提交）。迁移只搬运代码、配置、脚本与开发文档，不迁移 `node_modules`、`dist`、`__pycache__`、课程缓存、zip 快照等可再生成或调试残留内容。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **误搬产物会直接污染初始提交**：`frontend/node_modules`、`frontend/dist`、`backend/cache/data`、`选课工具.zip` 合计超过 30MB 且可再生成；必须按 §3 排除清单执行，提交前用 `git ls-files` 复核。
- ⚠️ **开发文档受 omd 管理，不能直接写影子**：`docs/development-status/summaries/` 与 `tasks/` 是权威镜像，直接复制会被下一轮镜像覆盖；摘要必须经 `omd edit begin/commit` 通道导入，否则 `docs_up_to_date` 门禁无法通过。
- ⚠️ **源与目标双副本可能分叉**：任务只复制不删除源目录；完成后两份代码并存，后续改动必须只在新目录进行，并在交接记录中写明。

## §2 触发停下报告的红线

- 目标目录在任务开始前已存在非 `.omd` 运行时文件、规划阶段之外的 `.git` 目录或提交 → 停下报告，不覆盖。规划阶段创建的 `.git` 与 `docs/development-status/` 属正常产物，可沿用。
- 排除清单中的任一路径出现在目标目录或 `git ls-files` 中 → 停下，清理后重做。
- 任何对业务源码逻辑的修改（除复制外）→ 停下，本任务不允许改代码行为。
- 源目录出现删除、移动或被修改（`git -C ~/Localsend/选课 status` 相对任务开始时新增删除/修改）→ 停下报告。
- 无法确认 `scu_class` conda 环境是否存在不影响迁移；若因此无法完成 T3，可声明为遗留，不视为红线。
- 实际迁移文件数与 §5 估计偏差 ≥30% → 逐文件核对并停下报告。

## §3 文件变更指导

### P0 · 复制源码与运行配置

从 `~/Localsend/选课/选课工具/` 复制到 `/home/dandwan/Projects/SCUClass/选课工具/`：

- `backend/` 全部源码：`main.py`、`config.py`、`requirements.txt`、`models/`、`proxy/`、`routers/`、`scraper/`、`cache/cache_manager.py`、`cache/__init__.py`。**排除** `__pycache__/`、`*.pyc`、`.pytest_cache/`、`.benchmarks/`、`cache/data/`。
- `frontend/` 全部源码与配置：`src/`、`public/`、`index.html`、`package.json`、`package-lock.json`、`vite.config.ts`、`tsconfig*.json`、`.oxlintrc.json`、`.gitignore`。**排除** `node_modules/`、`dist/`。
- `scripts/`：`watch_ds.py`、`alert.sh`、`test_watch_ds.py`。**排除** `__pycache__/`。
- 根文件：`start.sh`、`README.md`、`CLAUDE.md`。
- `docs/development-status/.skill-package/` 原样保留。

**排除不复制**（显式列出，防止通配误带）：

```
frontend/node_modules/
frontend/dist/
**/__pycache__/
**/*.pyc
backend/.pytest_cache/
backend/.benchmarks/
backend/cache/data/
选课工具.zip
.captcha_preview.png
.claude/scheduled_tasks.lock
```

复制后保持 `start.sh`、`scripts/alert.sh` 的可执行位。

### P0 · 创建目标 `.gitignore`

在 `SCUClass/选课工具/.gitignore` 写入并至少覆盖：

```
__pycache__/
*.py[cod]
.pytest_cache/
.benchmarks/
node_modules/
dist/
docs/development-status/.omd/
backend/cache/data/
选课工具.zip
.captcha_preview.png
.claude/scheduled_tasks.lock
.DS_Store
```

保留 `backend/cache/cache_manager.py`（源码），只忽略 `backend/cache/data/`（运行数据）。

### P1 · 迁移开发状态文档

- 把源仓库根 `~/Localsend/选课/docs/development-status/` 下的历史文档复制到 `SCUClass/选课工具/docs/development-status/archive/`，保留原相对结构：`00-index.md`、`10-project-overview.md`、`handoff-updates/`、`tasks/001-*`~`003-*`、`summaries/`。归档目录不参与 omd 镜像，避免与权威冲突。
- 摘要另行通过 omd 通道导入：对 `summaries/选课工具/**` 中的每个 `.md`，执行 `omd edit begin --token <实现令牌> --files summaries/<路径>`，写入源摘要内容，再 `omd edit commit`。摘要路径保持 `summaries/选课工具/backend/...` 前缀（与目标源码路径 `选课工具/backend/...` 一致）。
- 归档文档中的路径说明做最小修正：项目根由 `选课/` 改为 `SCUClass/选课工具/`；原参考脚本（`排重/`、`每日更新/` 等）标注为“源仓库中的参考脚本，未随本任务迁入”。不改历史交接记录的事实内容。

### P2 · 文档一致性（可选，不阻塞）

- `README.md` 的「待实现」一节已与实现不符（选课提交、抢课、概率均已实现）；可在本次顺手更新，也可留待后续任务。若更新，只改事实描述，不调整功能。

### 将修改的文件

无业务源码修改。仅创建目标 `.gitignore`，并可能更新目标 `README.md`（P2 可选）。

### 将创建的文件

`SCUClass/选课工具/` 下全部迁移文件；`docs/development-status/archive/`；经 omd 权威写入的摘要。

### 将删除的文件

无。源目录 `~/Localsend/选课/` 保持原样。

## §4 约束与注意事项

- **不安装依赖**：不执行 `npm install`、`pip install`；`node_modules` 由用户后续自行恢复。后端依赖沿用机器上已有的 `scu_class` conda 环境。
- **不迁移运行数据**：课程缓存、cookie 会失效，首次运行需重新登录并重新同步课程。
- **不改业务逻辑**：所有 `.py`、`.ts`、`.tsx` 文件按字节复制；不改端口、conda 环境名、教务地址等配置。
- **Git 提交边界**：规划收尾会先建立仓库并提交任务提案；实现提交由最后阶段的 `sub_repo` 门禁触发（答案填 `.`），不手工 `git commit`，也不改写规划提交。提交前确认 `docs/development-status/.omd/` 已被忽略。
- **源目录只读**：`~/Localsend/选课` 在本任务中不得写入（omd 运行时态在目标项目，不在源项目）。
- **安全**：迁移文件不含明文账号密码；`watch_credentials.json` 在 `~/.config`，不在项目内，不复制。
- **并发/性能**：无并发改动；复制用 `rsync -a` 串行执行，避免并行写同一目标。

## §5 代码量估计

| 类别 | 文件数（约） | 行数（约） | 变化量 |
|------|------------|-----------|--------|
| 后端 Python | 18 | 3,300 | 复制，0 逻辑变更 |
| 前端 TS/TSX/CSS | 20 | 4,400 | 复制，0 逻辑变更 |
| 脚本 | 3 | 650 | 复制 |
| 配置/入口 | 8 | 500 | 复制 + 新增 `.gitignore`（约 15 行） |
| 文档/摘要 | 35 | 3,000+ | 归档 + omd 导入 |
| **合计** | **约 80** | **约 11,800** | **新增 15 行，其余为复制** |

**代码量漂移警报**：实际复制文件数偏离估计 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- **完整性**：源码文件一个不漏；先复制、后核对清单，再初始化 Git。
- **清洁性**：排除清单必须在 `git status --ignored` 与 `git ls-files` 中复核；不提交任何二进制大文件。
- **可执行权限**：`start.sh`、`scripts/alert.sh` 必须保留 `+x`。
- **文档通道**：摘要只能经 omd 权威写入；归档目录与影子目录分离，防止镜像覆盖。
- **可追溯**：交接记录写明源路径、目标路径、排除项与恢复依赖的命令。

## §7 疑问

用户已确认：仅迁移 Web 选课工具、初始化新 Git 仓库做初始提交、排除全部可再生产物、复制并保留源目录。剩余两项按默认决策执行并在报告中标注：目标布局保留 `选课工具/` 子目录；源仓库根的历史开发文档归档并与摘要一并迁移。

## §8 测试流程

在目标项目内、不依赖教务系统的离线条件下逐项执行：

| 用例 | 操作 | 通过标准 |
|------|------|---------|
| T1 结构完整 | 检查 `backend/main.py`、`backend/config.py`、`backend/routers/grab.py`、`backend/scraper/courses.py`、`frontend/src/App.tsx`、`frontend/package.json`、`start.sh`、`scripts/watch_ds.py`、`README.md`、`CLAUDE.md` | 全部存在 |
| T2 排除生效 | `find . -name node_modules -o -name dist -o -name __pycache__ -o -name '*.pyc' -o -name '选课工具.zip' -o -name '.captcha_preview.png'` | 无输出（`dist` 仅允许出现在文档文字中） |
| T3 后端可导入 | `cd 选课工具/backend && conda run -n scu_class python -c "import main"` | 成功；环境不存在则记录遗留，不阻塞 |
| T4 前端清单完整 | 核对 `package.json` 依赖与 `package-lock.json` 存在、`index.html`/`vite.config.ts`/`tsconfig*.json` 齐全 | 齐全，不执行安装 |
| T5 文档归档 | `docs/development-status/archive/` 含 `00-index.md`、`10-project-overview.md`、`handoff-updates/`、`tasks/`、`summaries/` | 齐全 |
| T6 摘要入库 | `omd summary dump --sub 选课工具` 或检查权威 `summaries/选课工具/**` | 关键摘要（main.py、config.py、courses.py、CoursesPage.tsx）可读出 |
| T7 Git 清洁 | `git ls-files` 不含排除项；`git status` 干净 | 通过 |
| T8 源目录未动 | `git -C ~/Localsend/选课 status --porcelain` 与任务开始时一致 | 仅允许无关的既有改动 |
| T9 权限 | `test -x start.sh && test -x scripts/alert.sh` | 通过 |

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 复制与归档 | T1、T2、T4、T5、T8、T9 通过 | 修正复制或排除规则后重跑 |
| s2 摘要与收尾 | T3、T6、T7 通过；报告与交接记录已写 | 修正摘要导入或忽略规则；仍失败则停下报告 |

## §9 提交约束

代码复制、`.gitignore`、归档文档、摘要库更新与实现报告必须捆绑在同一实现提交内，由 s2 的 `sub_repo` 门禁执行 `git add -A` 与 `git commit`（规划提交已存在，不改写）。不提交 `docs/development-status/.omd/`、依赖目录、缓存数据或 zip。

## §10 实施者打勾 checklist

- [ ] §3 P0 源码与配置已复制，排除清单逐项确认
- [ ] §3 P0 `.gitignore` 已创建并覆盖运行时态
- [ ] §3 P1 历史文档已归档到 `docs/development-status/archive/`
- [ ] §3 P1 摘要经 `omd edit` 通道导入
- [ ] §4 未安装依赖、未改业务逻辑、未写源目录
- [ ] §8 T1–T9 全部执行并记录结果
- [ ] §9 单一初始提交完成，`git ls-files` 清洁
