# 001 — 实现报告

## 范围

把临时目录 `~/Localsend/选课/选课工具` 的 SCU 选课 Web 工具整合到 `/home/dandwan/Projects/SCUClass/选课工具/`，保留源目录，新仓库以迁移后状态提交。只搬运代码、配置、脚本与开发文档，不迁移依赖、构建产物与运行缓存。

## 变更的代码区域

### 迁移（复制）

- `选课工具/backend/`：21 个文件（main.py、config.py、requirements.txt、models/、proxy/、routers/、scraper/、cache/cache_manager.py）
- `选课工具/frontend/`：33 个文件（src/、public/、index.html、package.json、package-lock.json、vite.config.ts、tsconfig×3、.oxlintrc.json、.gitignore）
- `选课工具/scripts/`：watch_ds.py、alert.sh、test_watch_ds.py
- 根级：start.sh、README.md、CLAUDE.md
- `选课工具/docs/development-status/.skill-package/`：10 个文件

### 新建

- `/home/dandwan/Projects/SCUClass/.gitignore`：忽略 `docs/development-status/.omd/` 与 `.DS_Store`
- `选课工具/.gitignore`：忽略 Python/Node 产物、`backend/cache/data/`、zip、验证码调试图与 .claude 锁文件
- `选课工具/docs/development-status/archive/`：36 个历史开发文档（00-index、10-project-overview、handoff-updates、tasks、summaries）
- omd 摘要库：28 个摘要，经 `omd edit begin/commit` 写入权威并镜像到 `docs/development-status/summaries/选课工具/**`

### 未迁移（按用户确认排除）

`frontend/node_modules/`、`frontend/dist/`、`__pycache__/`、`*.pyc`、`backend/.pytest_cache/`、`backend/.benchmarks/`、`backend/cache/data/`、`选课工具.zip`、`.captcha_preview.png`、`.claude/scheduled_tasks.lock`。

### 文档修正

归档版 `00-index.md`、`10-project-overview.md` 做了最小路径修正：项目根改为 `SCUClass/选课工具/`，旧脚本（排重/、每日更新/ 等）标注为“源仓库中的参考脚本，未随本任务迁入”。历史交接记录事实内容未改。

## 验证

| 用例 | 结果 |
|------|------|
| T1 结构完整 | ✅ backend/main.py、config.py、routers/grab.py、scraper/courses.py、frontend/src/App.tsx、package.json、start.sh、scripts/watch_ds.py、README.md、CLAUDE.md 全部存在 |
| T2 排除生效 | ✅ node_modules、dist、__pycache__、*.pyc、zip、`.captcha_preview.png`、.pytest_cache、.benchmarks、lock 均未进入目标 |
| T3 后端可导入 | ✅ `conda run -n scu_class python -c "import main"` → import ok |
| T4 前端清单 | ✅ package.json、package-lock.json、index.html、vite.config.ts、tsconfig×3 齐全，未安装依赖 |
| T5 文档归档 | ✅ archive 下五类齐全，36 个文件 |
| T6 摘要入库 | ✅ `omd summary dump --sub 选课工具` 可读出，影子目录 28 个摘要 |
| T7 Git 清洁 | ✅ `.omd/` 被忽略；`git ls-files` 无排除项（提交后复核） |
| T8 源目录未动 | ✅ `git -C ~/Localsend/选课 status --porcelain` 与基线一致 |
| T9 权限 | ✅ start.sh、scripts/alert.sh 可执行 |

## 关键决定

- 目标布局保留 `选课工具/` 子目录（用户未另行指定，按默认布局）。
- 历史开发文档归档到 `docs/development-status/archive/`，不直接写 omd 影子，避免被镜像覆盖。
- 摘要内容保持原路径前缀 `summaries/选课工具/...`，与目标源码 `选课工具/...` 对应。
- 文件数 107（源码 70 + 归档 36 + .gitignore 1）对比提案估计约 84，偏差 +26%（低于 30% 红线），已逐文件 diff 核对，无遗漏或误带产物。

## 遗留问题

- 依赖需恢复：`cd 选课工具/frontend && npm install`；后端沿用机器已有 `scu_class` conda 环境。
- 课程缓存未迁移（`backend/cache/data/`），首次运行需重新登录教务并同步课程。
- 源副本 `~/Localsend/选课/` 保留作为对照；后续改动只在新目录进行，避免两份代码分叉。
- 源仓库本身存在任务开始前的未提交改动（18 个已修改文件与未跟踪数据），已原样保留，不属于本任务。

## 恢复运行

```bash
cd /home/dandwan/Projects/SCUClass/选课工具
cd frontend && npm install && cd ..
./start.sh            # 后端 :8000 + 前端 :3456
```

登录后进入「可选课程」页触发首次课程同步。
