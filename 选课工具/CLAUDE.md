<!-- HANDOFF-SKILL-START -->
<!-- Version: 2026-06-23.1 -->
<!-- Source: docs/development-status/.skill-package/ -->

# Development Handoff Skill — 启动检测与规范

## 版本检测（Agent 启动时自动执行）

在每次对话开始时，检查本地 handoff skill 状态：

1. 检查 `~/.claude/skills/development-project-handoff/SKILL.md` 是否存在。
2. 如果技能**未安装**：
   - 读取 `~/.claude/.handoff-skill-ignored`（如果存在）。此文件每行包含一个项目绝对路径。
   - 如果当前项目的绝对路径在忽略文件中 → 静默跳过，不执行任何操作。
   - 如果未被忽略 → 通过 AskUserQuestion 弹窗提示用户，提供三个选项：
     - **安装/更新** — 复制 `docs/development-status/.skill-package/` 到 `~/.claude/skills/development-project-handoff/`，然后用 `claude-md-snippet.md` 的内容替换项目 CLAUDE.md 中的 `<!-- HANDOFF-SKILL-START -->` … `<!-- HANDOFF-SKILL-END -->` 块。
     - **忽略（本次）** — 不做持久化操作；下次对话仍会提示。
     - **永久忽略** — 将当前项目的绝对路径追加写入 `~/.claude/.handoff-skill-ignored`。
3. 如果技能**已安装**，读取两个 VERSION 文件进行对比：
   - **版本一致** → 无需提示，直接加载本地完整 skill，正常使用。
   - **版本不一致** → **自动双向同步，无需询问用户**：
     - 项目版本 > 本地版本：复制 `docs/development-status/.skill-package/` 到 `~/.claude/skills/development-project-handoff/`，覆盖本地。
     - 本地版本 > 项目版本：复制 `~/.claude/skills/development-project-handoff/` 到 `docs/development-status/.skill-package/`，覆盖项目包。
     - 同步完成后，同时用 `claude-md-snippet.md` 的最新内容更新项目 CLAUDE.md 中的 `<!-- HANDOFF-SKILL-START -->` … `<!-- HANDOFF-SKILL-END -->` 块。
     - 同步完成后重新加载 skill。

VERSION 文件使用日期戳（例如 `2026-06-20`）。字符串比较即可。

## Handoff Skill 使用规则

此技能在「是否为小修复？→ 否」分支下包含**两条独立路线**，互不为对方前置条件。路线 2 仅依赖磁盘上的 `tasks/NNN/proposal.md`，不依赖路线 1 的运行状态。路线 2 完成后，用户回到路线 1 由路线 1 agent 检查实现是否与方案一致——如有偏差，以解决偏差为新任务重走路线 1。完整流程详见 SKILL.md。

- **新增功能 (New feature)**：必须走完整双线流程（路线 1 规划 → 路线 2 实现），无例外。
- **修 bug (Bug fix)**：
  - 若符合"小修复"标准（见下方「小修复豁免」），可跳过双线流程直接修复。
  - 其他所有 bug 必须走完整双线流程。
- **重构 / 审查 / 调研 (Refactor, review, investigate)**：必须走完整双线流程。

### Bug 修复标准

- 当根因仍然存在时，不要默认为补丁式、变通式或最小 diff 式的 bug 修复。
- 识别根因并设计修复方案，使其可维护、可扩展且符合工程质量。
- 倾向于一致的修复，而非堆砌条件判断、绕过逻辑或狭隘的特殊情况处理。
- 当 bug 是结构性的，且结构性修复是最干净、最持久的解决方案时，允许并鼓励大规模或破坏性修复。
- 如果 bug 需要大规模或破坏性修复，必须走完整双线流程（路线 1 规划 → 路线 2 实现）。

### 小修复豁免

仅当**所有**以下条件同时满足时，bug 修复可以跳过完整双线流程（即跳过路线 1 和路线 2），直接修复：

- 修复限于单个文件。
- 根因立即可见（拼写错误、变量名错误、缺少 null/undefined 守卫、琐碎的逻辑错误）。
- 无 API 契约、数据模式或接口变更。
- 无架构或结构性变更。
- 修复范围小（通常 1-10 行代码）。

如果任一条件不满足，该修复**不是**小修复，必须走完整双线流程。

跳过流程时：仍需创建合适的提交；仍需更新相关摘要；如需，在交接日志中做简要记录。

## 摘要优先探索

当需要探索（explore）代码库以理解代码结构、查找相关文件、或了解实现细节时，**禁止直接读取源码文件**。

必须按以下顺序操作：
1. 首先浏览 `docs/development-status/summaries/` 目录，通过摘要文件了解代码结构、文件关系、和关键符号（类名/函数名）
2. 仅当摘要信息不足以支撑当前任务时，才针对性地读取具体源码文件
3. 如果目标文件尚未创建摘要，读取源码后必须先创建摘要，再继续后续工作

**此规则适用于所有子 agent（包括 Explore agent）** — 在派发子 agent 时，必须在 prompt 中明确要求其遵守摘要优先协议。

**路线 1 特殊强化**：在规划阶段，千方百计避免读取源码。即便需要描述每个文件的变更方向，也仅通过摘要获取信息。摘要中的功能描述、关系图和关键词表足以支撑变更指导的撰写。

<!-- HANDOFF-SKILL-END -->

# SCU 选课工具

四川大学统一选课辅助工具 — 带浏览器 UI 的一体化选课工具。
