# 011 — 课表分类、恒定课表与启动引导

## §1 概述

在现有模拟课表能力上增加三类课表语义（临时 / 候选 / 恒定），用「恒定课表」替代原「预制课程」作为新方案的默认基线；临时课表置顶并支持用户与 Agent 一键清理；恒定课表在教务已选课程缺失其课程时只做「只减不增」的更新询问。同时把双轴统计图的固定量程改为按真实数据自适应，并新增每个后端进程只弹一次的 Markdown 启动弹窗。所有新增 UI 沿用现有 Apple / Google 风格设计系统，不引入新依赖。

### ⚠️ 本任务的核心风险与警告

- ⚠️ `Plan` / `PlanItem` 契约变更必须向后兼容：旧计划 JSON 无 `kind` 时按候选课表处理，旧 `prefab` 字段保留但不再参与新逻辑；任何删除或重命名既有字段的动作立即停下。
- ⚠️ 「恒定课表不能被 Agent 编辑」必须在服务层强制，而不是只写在提示词里。加课、删课、批量替换、patch、优化写回、版本回滚、复制/重命名/删除等每条写路径都要校验，漏一条等于约束失效。
- ⚠️ 恒定课表的「只减不增」更新只能移除教务已选课程中不存在的恒定课程，绝不能借机加入课程或改动其它方案。
- ⚠️ 一键清理临时课表不可撤销；必须二次确认、只删除 `kind=temporary`，不得误删候选/恒定课表。
- ⚠️ 统计图自适应不得产生 NaN/Inf、空量程或误导性坐标；两条轴必须各自按对应统计量量程计算。
- ⚠️ 启动弹窗与恒定课表询问的「会话内只一次」状态只在后端进程内存中保存，后端重启自动恢复；不得写入 localStorage / sessionStorage 或用户配置文件。
- ⚠️ 新 UI 必须复用 `index.css` / `styles/layout.css` / `styles/pages.css` 的 token 与共享类（按钮、卡片、弹窗、标签），不得写成内联样式或另起一套视觉。

## §2 触发停下报告的红线

- 任何 Agent 工具或 AI 调用路径能新增、删除、patch、替换、优化、回滚恒定课表或标记为恒定的课程项，立即停下报告。
- 一键清理临时课表误删候选/恒定课表，或删除前没有二次确认，立即停下报告。
- 恒定课表同步加入课程、修改其它方案，或把「只减不增」实现成双向同步，立即停下报告。
- 为兼容旧数据而重置、丢弃或改坏用户现有计划、版本历史、设置，立即停下报告。
- 统计图仍存在写死的 0–100 / 0–12 / 0–100% 量程，或出现 `NaN`、`Infinity`、空图，立即停下报告。
- 启动弹窗或恒定课表询问使用 localStorage / sessionStorage 记录「已弹过」，或后端重启后仍不恢复询问，立即停下报告。
- 引入第三方 Markdown / 图表 / UI 库，或把弹窗样式写成内联，立即停下报告。
- 丢失现有计划 CRUD、分析、周序列、版本回滚、一键选课、AI 侧栏、评价库能力，立即停下报告。
- 后端 unittest、`npm run build` 或 `npm run lint` 失败且未修复，不得进入下一阶段。
- 实际代码量偏离 §5 估算 30% 及以上时，逐文件核对并停下报告。

## §3 文件变更指导

优先级 P0 必须完成，P1 同阶段内完成。实施严格按 route.toml 阶段推进。

### 后端：契约与数据层

- `backend/models/schemas.py`（P0）：新增 `PlanKind` 枚举（`temporary` / `candidate` / `constant`）；`Plan` 增加 `kind`（默认 `candidate`），`PlanSummary` 增加 `kind`；`PlanItem` 增加 `constant: bool = False`。保留既有 `prefab` 字段以兼容旧 JSON，但新代码不再写入或据此过滤。新增 `PlanKindUpdateRequest`（仅 `temporary`/`candidate`）与恒定课表状态/同步响应模型（存在性、是否为空、缺失课程列表、会话内是否已忽略、教务课表是否可用）。
- `backend/plans/store.py`（P0）：`_normalize` 兼容旧 JSON（缺 `kind` 补 `candidate`、缺 `constant` 补 `false`）；`list_plans` 默认排除恒定课表；新增恒定课表读写与单例约束（同 client 最多一张，名称「恒定课表」）；`create_plan` 默认从当前恒定课表复制课程并置 `constant=True`（不再看 `prefab`、不再因 `from_schedule` 只带预制项）；向非恒定方案添加/替换课程时，若该课程存在于恒定课表则标记 `constant=True`；向恒定课表添加的课程一律 `constant=True`；`duplicate_plan` 复制恒定来源的标记但新方案为候选（复制临时方案仍为临时）；新增批量删除所有临时方案、只减不增地移除恒定课程、修改方案类型（仅临时⇄候选）的原子操作；`ensure_default_plan` 不再自动创建「当前课表」（保留函数与端点兼容，返回未创建）。
- 新增 `backend/plans/constant.py`（P0）：依赖 store 与 `course_resolver.schedule_items`，实现恒定课表引导与同步：由当前教务已选课程建立恒定课表（幂等）、计算恒定课表中不在教务课表的课程（按 `course_code+seq_code`）、只删除这些课程、以及「本后端进程内本 client 已忽略更新/已拒绝引导」的内存状态。所有读写走 store 的 client 锁，状态在后端重启后自然清空。
- `backend/tests/test_plan_store.py`、新增 `backend/tests/test_plan_constant.py`（P0）：覆盖旧 JSON 兼容、恒定单例、新建方案带入恒定课程、恒定标记、临时清理只删临时、只减不增、会话内存重置（新进程模拟）、方案类型修改。

### 后端：路由、工具层与 Agent 权限

- `backend/routers/plans.py`（P0）：新增 `GET /plans/constant`（恒定摘要，无则 null）、`POST /plans/constant/from-schedule`（需登录、幂等建立）、`GET /plans/constant/status`（存在性/缺失课程/是否已忽略；未登录时标明教务不可用）、`POST /plans/constant/dismiss-update`、`POST /plans/constant/dismiss-bootstrap`、`POST /plans/constant/sync`（只减不增，需登录）、`POST /plans/cleanup-temporary`、`PATCH /plans/{id}/kind`。静态路径必须声明在 `/plans/{plan_id}` 之前。`GET /plans` 不再返回恒定课表。所有返回 Plan 的端点继续重算资格。
- `backend/routers/intro.py`（P0）新增并在 `backend/main.py` 注册：`GET /api/intro/status` 按 client 标识在进程内存记录并返回「本次是否首次」，同进程第二次起返回 false；后端重启后恢复。不读写磁盘、不写 localStorage、不含敏感数据。
- `backend/plans/tools.py`（P0）：新增 `cleanup_temporary`、`set_plan_kind`、`plan_constant_status` / bootstrap / sync 的服务层封装；所有写函数在 `source="ai"` 时拒绝恒定课表与 `constant=True` 课程项；优化写回必须保留恒定课程（与 locked/required/forced 同等），版本回滚涉及恒定课程时拒绝 AI 执行。
- `backend/ai/agent.py`（P0）：新增工具 `plan_set_kind`（仅临时⇄候选）与 `plan_cleanup_temporary`；所有计划写工具接入恒定权限校验，返回可读中文错误；工具结果展示 `kind` 与恒定标记；工具白名单继续自检不含 `select`/`grab`。
- `backend/ai/prompt.py`（P1）：把课表约定改为三类：恒定课表对 Agent 只读、恒定课程不可编辑、临时课表用于草稿且可用清理工具、候选课表由用户维护；保留原长度上限与注入防护。
- `backend/tests/test_plans_api.py`、`backend/tests/test_plan_tools.py`、`backend/tests/test_ai_agent.py`、`backend/tests/test_ai_prompt.py`、新增 `backend/tests/test_intro_api.py`（P0）：覆盖新端点、登录要求、只减不增、重复建立幂等、临时清理边界、AI 所有写路径拒绝恒定、会话状态进程内语义、提示词包含恒定只读约定。

### 前端：数据层

- `frontend/src/api/client.ts`（P0）：同步 `PlanKind`、`Plan.kind`、`PlanSummary.kind`、`PlanItem.constant`；新增恒定摘要/状态/建立/忽略/同步、临时清理、类型修改、启动状态接口与类型；`createPlan` 不再依赖 `from_schedule`；保持既有函数与 401 语义。
- `frontend/src/hooks/usePlans.ts`（P0）：新增恒定摘要/状态查询与建立、忽略、同步、清理临时、修改类型 mutation；统一失效 plans / plan / planAnalysis / planSeries / planSettings / planVersions / constant 相关 query。
- 新增 `frontend/src/hooks/useIntro.ts`（P1）：只在 App 挂载时请求一次启动状态，返回是否显示。

### 前端：统计图自适应

- `frontend/src/pages/PlansPage.tsx` 的 `PlanStatsChart`（P0）：移除固定 0–100 / 0–12 / 0–100% 量程；按轴所属统计量的可见序列计算自适应域（数据最小/最大值 + 留白 + 好看的刻度步长），概率轴限制在 0–100%、压力/课时下限不低于 0；两轴独立计算；空数据、单点、全等值有稳定量程；刻度、网格、折线/柱状、悬停提示全部使用新比例尺。
- `frontend/src/styles/pages.css`（P0）：调整坐标轴标签宽度、网格与响应式，不改变现有视觉风格。

### 前端：启动弹窗

- 新增 `frontend/src/utils/markdown.tsx`（P0）：零依赖、安全的轻量 Markdown 渲染（标题、粗斜体、行内代码、代码块、有序/无序列表、链接、分隔线、段落），只输出 React 元素，不使用 `dangerouslySetInnerHTML`，不执行原始 HTML。
- 新增 `frontend/src/components/IntroModal.tsx`（P0）：Markdown 渲染正文，首行加粗免责声明「本工具只提供信息检索功能，不保证信息绝对准确，请注意核实。本工具不提供任何选课建议。」；内容为简易使用教程（登录、可选课程、我的课表、模拟课表的临时/候选/恒定、评价库、AI 助手、风险提示）；右下角「确认」按钮；`role="dialog"`、`aria-modal`、焦点管理、Esc 不关闭（必须确认）。
- `frontend/src/App.tsx` / `frontend/src/main.tsx`（P0）：App 启动时调用一次状态接口并挂载弹窗；新增 `styles/intro.css` 并在入口引入。
- 新增 `frontend/src/styles/intro.css`（P0）：Apple / Google 风格弹窗（中性白底、16px 圆角、克制阴影、系统字体、主色确认按钮、移动端自适应、正文最大高度滚动），只使用现有设计 token。

### 前端：恒定课表与临时课表 UI

- `frontend/src/pages/PlansPage.tsx`（P0）：方案下拉只列临时/候选（临时置顶并带「临时」徽标），恒定课表作为下拉上方单独置顶区域展示（存在时显示课程/学分并可点击选中编辑，不存在时提供「以教务已选课程建立」）；新建方案不再有「用教务课表预置」选项，并明确提示自动带入恒定课程；授课表与课程项列表用「恒定」标签替换「预制」开关；增加临时课表一键清理按钮（仅存在临时方案时显示，二次确认列出将被删除的方案）；增加临时⇄候选类型切换（不出现恒定选项）；首次无恒定课表与「教务课表缺少恒定课程」两种询问弹窗放在本页，选择「暂不更新」时调用忽略接口，本后端进程内不再询问。
- `frontend/src/components/ScheduleGrid.tsx`（P1）：保持现有标签接口，支持页面传入「恒定」标签，不改变冲突/锁定/并排逻辑。
- `frontend/src/styles/pages.css`（P0）：新增恒定置顶区、类型徽标、临时清理确认、恒定标签与两种询问弹窗样式，复用现有 `.card`、`.modal`、`.tag`、`.btn` 等类。

### 文档

- 更新 `架构.md`、`模块设计.md`、`背景.md`、`规范.md` 与上述源码摘要，记录三类课表、恒定课表生命周期、AI 只读边界、启动弹窗会话语义与自适应图表口径。

## §4 约束与注意事项

- 数据兼容：旧状态文件必须可读；`kind` 缺省为 `candidate`，`constant` 缺省为 `false`；`prefab` 保留但不参与新业务，不新增依赖该字段的 UI。
- 恒定课表单例：每个 client 最多一张；名称固定「恒定课表」；允许用户像普通方案一样编辑、分析、查看版本；对 Agent 完全只读。
- 恒定标记是快照语义：新方案创建时复制恒定课程并标记；恒定课表后续变化不自动同步到其它方案；从恒定课表加入的课程在所有方案中都标记为恒定，Agent 不可修改。
- 会话状态：恒定更新忽略、恒定引导忽略、启动弹窗均保存在后端进程内存，按 client 标识隔离；重启后端后全部恢复提问/弹窗。并发请求需保证只记录一次。
- 并发与持久化：新增 store 操作复用每 client 的 `asyncio.Lock` 与原子写；批量删除临时方案、同步恒定课程、修改类型都只产生一次版本快照或一次原子写。
- 安全：不记录教务凭据、Cookie、验证码；新接口鉴权口径与现有计划接口一致（涉及教务数据的需要登录）；错误信息不包含本机绝对路径。
- 前端：所有新组件走共享样式类与设计 token，不引入第三方依赖；保持 1440/1024/390 无横向溢出，兼容 AI 侧栏挤压布局。
- 兼容：`from_schedule` 请求字段可保留但忽略，前端不再发送；`ensure-default` 前端不再调用，后端保留但不再自动生成「当前课表」。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `backend/models/schemas.py` | ~420 | +45 | ~465 |
| `backend/plans/store.py` | ~620 | +180 | ~800 |
| `backend/plans/constant.py` | 0 | +160 | ~160 |
| `backend/plans/tools.py` | ~500 | +90 | ~590 |
| `backend/routers/plans.py` | ~480 | +150 | ~630 |
| `backend/routers/intro.py` | 0 | +55 | ~55 |
| `backend/main.py` | ~120 | +3 | ~123 |
| `backend/ai/agent.py` | ~900 | +90 | ~990 |
| `backend/ai/prompt.py` | ~260 | +35 | ~295 |
| 后端测试（5 个文件） | ~1600 | +380 | ~1980 |
| `frontend/src/api/client.ts` | ~900 | +110 | ~1010 |
| `frontend/src/hooks/usePlans.ts` | ~220 | +70 | ~290 |
| `frontend/src/hooks/useIntro.ts` | 0 | +25 | ~25 |
| `frontend/src/pages/PlansPage.tsx` | ~1500 | +260 | ~1760 |
| `frontend/src/components/ScheduleGrid.tsx` | ~200 | +5 | ~205 |
| `frontend/src/utils/markdown.tsx` | 0 | +150 | ~150 |
| `frontend/src/components/IntroModal.tsx` | 0 | +140 | ~140 |
| `frontend/src/App.tsx` | ~80 | +5 | ~85 |
| `frontend/src/main.tsx` | ~15 | +1 | ~16 |
| `frontend/src/styles/intro.css` | 0 | +130 | ~130 |
| `frontend/src/styles/pages.css` | ~2600 | +130 | ~2730 |

合计：约 2000 行（含测试约 380 行）。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- 权限：Agent 的恒定只读约束必须在服务层与工具层双重保证；错误信息明确说明「恒定课表/课程仅用户可编辑」，不抛未捕获异常。
- 一致性：恒定课表与普通方案共用 `Plan` 契约、分析、周序列与版本历史；返回 Plan 的端点仍按当前设置重算资格。
- 幂等：以教务课表建立恒定课表、对恒定课表执行只减不增同步均可重复调用且不会重复建账/重复删除。
- 韧性：教务未登录或获取课表失败时，恒定状态接口返回可读状态而非 500；同步失败不写任何数据。
- 图表：自适应域计算是纯函数，需处理空序列、单点、全等值、跨零概率边界；所有输出有限且刻度不重叠。
- 弹窗：每后端进程、每 client 只展示一次；关闭唯一入口是「确认」；焦点进入弹窗、确认后归还；移动端可滚动。
- UI：新视觉与现有页面一致：白色卡片、16px 圆角、细边框、克制阴影、胶囊按钮、蓝色主色；不出现悬浮无对齐的元素。
- 性能：恒定状态计算只做内存比较 + 一次课表抓取；图表自适应只在前端对已有序列做 O(n) 计算，不新增网络请求。

## §7 疑问

已通过方案打磨阶段与用户确认：

1. 旧「当前课表」与预制标记：保留旧方案为普通候选，恒定课表从空开始，首次按新逻辑询问；移除预制逻辑。
2. 恒定课表呈现：在方案选择上方单独置顶区域展示，不混入普通方案下拉。
3. 新建课表：只默认带入恒定课程，移除「用教务课表预置」入口与行为。
4. 临时⇄候选切换：Agent 工具与用户 UI 都支持，禁止切换到恒定。

无遗留模糊点。

## §8 测试流程

所有后端测试在临时目录运行，计划存储、恒定状态与测试数据不写入项目目录；前端不引入新测试框架。

1. 后端 store 单测：旧 JSON 兼容、恒定单例、新建方案种子与恒定标记、临时清理边界、只减不增、类型修改、版本快照。
2. 后端 API 单测：新端点成功/未登录/不存在/重复调用；`GET /plans` 排除恒定；临时清理只删临时；启动状态同进程只弹一次。
3. 后端 AI 单测：脚本化假流验证新增工具、恒定写路径全部拒绝、提示词含恒定只读约定、白名单不含 select/grab。
4. 前端：`npm run build`、`npm run lint`；手工检查 1440/1024/390 下统计图自适应（空/单点/多曲线）、恒定置顶区、两种询问、临时清理确认、启动弹窗 Markdown 渲染与滚动。
5. 残留检查：`git status` 只含本任务文件；无测试临时目录、无用户数据、无本机路径写入仓库。

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 后 | 后端 store/恒定模块测试通过，旧数据兼容用例通过 | 修复后重跑，不进入 s2 |
| s2 后 | 新 API/AI 测试通过，AI 恒定写路径全部拒绝 | 修复后重跑，不进入前端 |
| s3 后 | 类型检查与 lint 通过，hooks 失效键完整 | 修复后再进入 UI |
| s4/s5 后 | 图表无 NaN/固定量程；弹窗只弹一次且 Markdown 正确 | 修复后重跑 build/lint |
| s6 后 | 恒定置顶、临时清理、两种询问与类型切换手工验证通过 | 修复后重跑 |
| s7 后 | 后端全套测试、前端 build/lint 全绿，文档已更新 | 不得提交 |

## §9 提交约束

代码变更、摘要更新、被依赖关系修复与交接记录必须捆绑在同一提交内；不手工 commit，由最后阶段 `sub_repo` 门禁统一提交。

## §10 实施者打勾 checklist

- [ ] §3 后端契约与 store 兼容旧数据
- [ ] §3 恒定模块：建立、状态、只减不增、会话内存
- [ ] §3 新路由、临时清理、类型修改、启动状态
- [ ] §3 Agent 恒定只读在所有写路径生效，新增工具与提示词
- [ ] §3 前端类型、hooks、恒定/临时 UI、自适应图表
- [ ] §3 启动弹窗与零依赖 Markdown 渲染，视觉与现有页面一致
- [ ] §4 不引入新依赖、不写内联样式、不破坏既有能力
- [ ] §8 测试与 build/lint 全部通过，残留检查干净
- [ ] 文档与摘要已更新
