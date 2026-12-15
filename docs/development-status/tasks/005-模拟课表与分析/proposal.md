# 005 — 模拟课表与分析

## §1 概述

新增「模拟课表与数据」能力：用户可维护多张命名的模拟课表，在独立页面以 7×12 周视图查看，并手动增删课程、标记锁定/必选；系统按用户填写的专业/年级、课余量与时间冲突评估每门课是否可选，并提供显式「强制加入」跳过资格限制（仅用于方案对比，仍要求课程真实存在）；页面同时展示确定性统计与基于蒙特卡洛的期望/风险分析（选中概率、课时、满课概率、每日压力、午休/晚餐/过夜自由时间、午觉是否充足），并提供随周次变化的压力折线图。首次进入且无任何模拟课表时，自动用当前真实课表生成一张可编辑的「当前课表」。

本任务是 AI 选课功能的地基阶段，**不接入任何 LLM/OpenAI API**；AI 工具层、API Key 配置、对话界面均留待后续任务。真实选课/抢课端点在本次范围内不可被调用或修改。

### ⚠️ 本任务的核心风险与警告

- ⚠️ **周次解析是自由文本**：现有 `week_desc` 是教务给出的文本（如 `1-16周`、`2-16双周`、`1-8,10-16周`）。解析失败必须显式降级并在界面提示，不能静默按全学期计算后当作准确结果。
- ⚠️ **概率不是真实中签率**：教务没有抽签历史，单课概率只能取 `remaining/capacity` 启发式；UI 与文档必须标注「余量估算」，不得表述为真实中签概率。
- ⚠️ **压力与满课口径是自定义模型**：`1-8 节全占 = 满课`、可解释加权压力公式、午休阈值均为按用户确认定义的模型，参数必须可配置、界面可见，不能当成教务官方指标。
- ⚠️ **范围红线**：不实现 LLM、不新增 `/select`/`/grab` 调用、不修改真实选课流程。任何「让 AI 自动选课」的代码都不得进入本任务。
- ⚠️ **存储位置**：模拟课表落盘到项目外的运行数据目录（`~/.cache/scu-course-tool/plans/`），不得写入项目目录或提交历史。
- ⚠️ **资格判定是启发式**：专业/年级限制只能从 `restriction` 自由文本与用户填写的专业做匹配；无法解析时只提示「限制说明，未校验」，不得谎称已判定。硬性不可选只看课余量 ≤ 0 与计划内时间冲突。
- ⚠️ **强制加入的边界**：`force=true` 只绕过资格判定，不绕过「课程必须真实存在于可选目录或真实课表」；查不到课程仍拒绝，避免伪造时间与 bug。强制项必须在课表与分析中显著标注。

## §2 触发停下报告的红线

- 需要修改 `routers/courses.py` 的选课、批量选课、`routers/grab.py` 抢课，或新增任何真实选课调用 → 停下报告。
- 需要引入 OpenAI/LLM SDK、API Key 表单、对话界面 → 停下报告，超出本任务范围。
- 实现中发现 `week_desc` 的常见格式无法覆盖（如教务实际输出与预期差异大），且无法在不猜测的前提下解析 → 停下报告并附样本，不能静默按全学期。
- 需要把 Plan 数据存进项目目录、`backend/cache/data/` 或浏览器 `localStorage` 作为唯一副本 → 停下报告，本任务要求后端持久化。
- 为支持强制加入而允许「凭空手填课程」或伪造上课时间 → 停下报告；强选只跳过资格限制，课程必须能在现有目录/课表中解析。
- 实际源码改动量偏离 §5 估计 ≥30% 且无法用注释/类型声明解释 → 逐文件核对并停下报告。
- 分析结果依赖真实教务登录而无法离线验证时：该项声明为遗留，不视为红线；不得猜测账号或用他人数据。

## §3 文件变更指导

按 P0 → P1 → P2 顺序实施。

### P0 · 后端数据契约与存储

**修改 `选课工具/backend/models/schemas.py`**，追加（不得改动既有模型）：

- `PeriodTime`：`period`(1-12)、`start`(HH:MM)、`end`(HH:MM)。
- `StressWeights`：`per_period`、`early_penalty`、`late_penalty`、`consecutive_penalty`、`campus_transfer_penalty`，均有默认值。
- `PlanSettings`：`periods: List[PeriodTime]`（12 节）、`sleep_wash_minutes: int`（默认 540）、`nap_sufficient_minutes: int`（默认 60）、`stress_weights: StressWeights`、`my_major: str`（默认空）、`my_grade: str`（默认空）。
- `PlanItem`：`course_code`、`seq_code`、`name`、`teachers`、`credit`、`time_slots: List[TimeSlot]`、`campus`、`classroom`、`week_desc`、`weeks: List[int]`、`capacity`、`enrolled`、`remaining`、`locked: bool`、`required: bool`、`source`（`catalog`/`schedule`/`manual`）、`snapshot_at`、`selectable: bool`（默认 True）、`select_reasons: List[str]`（默认空）、`forced: bool`（默认 False）。
- 分析明细：`PlanItemEligibility`（`course_code`、`seq_code`、`selectable`、`forced`、`reasons`、`probability`），供 `PlanAnalysis.items` 返回逐门资格与概率。
- `Plan`：`id`、`name`、`items: List[PlanItem]`、`created_at`、`updated_at`。
- `PlanSummary`：`id`、`name`、`item_count`、`total_credit`、`updated_at`。
- `DayAnalysis`：`weekday`、`expected_periods`、`periods_p80`、`expected_stress`、`stress_p80`、`full_day_probability`、`lunch_window_minutes`(Optional)、`dinner_window_minutes`(Optional)、`overnight_free_minutes`(Optional)、`nap_sufficient_probability`(Optional)。
- `WeekPoint`：`week`、`daily_avg_stress`、`weekly_total_stress`、`expected_periods`。
- `PlanConflict`：`course_a`、`course_b`、`weekday`、`overlap_periods`。
- `PlanAnalysis`：`plan_id`、`generated_at`、`iterations`、`days`、`weeks`、`conflicts`、`notes: List[str]`。
- 请求模型：`PlanCreateRequest`（`name`、`from_schedule: bool=false`）、`PlanRenameRequest`（`name`）、`PlanItemAddRequest`（`course_code`、`seq_code`、`force: bool=false`）、`PlanItemPatchRequest`（`locked: Optional`、`required: Optional`）。

**修改 `选课工具/backend/config.py`**：追加运行数据目录 `plan_store_dir`（默认 `~/.cache/scu-course-tool/plans`）、`plan_analysis_iterations`（默认 1000）、`default_period_times`（12 节默认钟点）、`default_sleep_wash_minutes`、`default_nap_sufficient_minutes`、`default_stress_weights`、`default_total_weeks`（默认 16，仅当无法从数据推导时使用）。所有值可由环境变量覆盖；禁止散落硬编码。

**新建 `选课工具/backend/plans/__init__.py`**（空包标记）。

**新建 `选课工具/backend/plans/weeks.py`**：
- `parse_weeks(week_desc: str) -> tuple[List[int], bool]`，返回（周次升序列表，是否成功解析）。
- 支持：`1-16周`、`1-8,10-16周`、`第1-16周`、`1,3,5-9周`、中文全角数字/逗号/破折号、`单周`/`双周`/`(单)`/`(双)` 标记、无「周」字但含数字范围的文本。
- 解析失败或空文本返回 `([], False)`；不做猜测。
- `max_week(items) -> int`：取所有 item 已解析周次的最大值；无可用数据时返回 `settings.default_total_weeks`。

**新建 `选课工具/backend/plans/store.py`**：
- 按 `client_id` 落盘：文件 `sha256(client_id)[:32].json`，内容 `{"settings": {...}, "plans": [...]}`。
- `get_client_id(request) -> str`：优先读 `X-Client-Id` 请求头，校验 `^[A-Za-z0-9_-]{8,64}$`；缺失或非法时回退为浏览器会话 id（与现有 `routers/*` 获取会话 id 的方式保持一致，抽成共享 helper），再哈希。
- 原子写入：临时文件 + `os.replace`；读取损坏 JSON 时把原文件改名为 `.corrupt-<ts>`，记 warning 并返回空数据。
- 每个 `client_id` 一把 `asyncio.Lock` 串行化写操作；文件 IO 通过 `run_in_threadpool` 执行，不阻塞事件循环。
- 提供 `load_state`、`save_state`、`default_settings()`、`list_plans`、`create_plan`、`delete_plan`、`rename_plan`、`duplicate_plan`、`add_item`、`remove_item`、`patch_item`、`ensure_default_plan`。
- `ensure_default_plan`：仅当该 client_id 下没有任何计划时，调用 `fetch_user_schedule` 生成名为「当前课表」的计划；课表为空或未登录则返回未创建，不写空计划。

**新建 `选课工具/backend/plans/course_resolver.py`**：
- `resolve_plan_item(client, course_code, seq_code) -> PlanItem | None`：先匹配 `fetch_available_courses(client, mode="free")` 的缓存结果，再匹配 `fetch_user_schedule(client)`；命中后转换为 `PlanItem`，`source` 分别记 `catalog`/`schedule`，并用 `parse_weeks` 填 `weeks`。均未命中返回 `None`。
- 真实课表来源的 item：`capacity/enrolled/remaining=0`，分析时视为必中（p=1）；可选目录来源的 item 分析时用 `remaining/capacity`。
- 不新增网络请求方式，复用现有 scraper 与 `client_manager` 会话客户端。

**新建 `选课工具/backend/plans/eligibility.py`**：
- `evaluate_item(item, plan_items, settings) -> tuple[bool, List[str]]`，返回（是否可选，原因列表）。
- 硬性不可选：`remaining <= 0`（课余量为 0）；与计划内其他课程在至少一周内同天节次重叠（计划内冲突）。
- 专业限制：`settings.my_major` 非空且 `restriction` 含「限/仅限」语义、且既不含 `my_major` 也不含其院系关键词时，判不可选并附原因；`my_major` 为空且 `restriction` 非空时只提示「未设置专业，专业限制未校验」，不据此判不可选。
- 软提示：`selection_mode == "志愿式"` 记录「志愿式，需抽签」；`restriction` 原文作为说明。软提示不改变 `selectable`。
- 不解析年级为硬性条件；`my_grade` 仅在原因文本中用于展示，避免误判。
- 加课时调用；分析时对所有 item 重新评估（设置可能变化）。

**新建 `选课工具/backend/routers/plans.py`**：
- `GET /api/plans` → `PlanSummary[]`。
- `POST /api/plans` → `Plan`（可 `from_schedule` 预置）。
- `POST /api/plans/ensure-default` → `{created: bool, plan: Plan | null}`（幂等；页面首次加载调用）。
- `GET /api/plans/{plan_id}` → `Plan`。
- `PATCH /api/plans/{plan_id}` → `Plan`（重命名）。
- `DELETE /api/plans/{plan_id}` → `{deleted: bool}`。
- `POST /api/plans/{plan_id}/duplicate` → `Plan`。
- `POST /api/plans/{plan_id}/items`（`force: bool=false`）→ `Plan`；重复课程 409；课程不存在 422；资格不可选且 `force=false` 时 422，`error` 中列出原因并提示「可强制加入」；`force=true` 时跳过资格判定并记录 `forced/selectable/reasons`。
- `DELETE /api/plans/{plan_id}/items/{course_code}/{seq_code}` → `Plan`。
- `PATCH /api/plans/{plan_id}/items/{course_code}/{seq_code}` → `Plan`（locked/required）。
- `GET /api/plans/settings` / `PUT /api/plans/settings` → `PlanSettings`。
- 注意路由顺序：`/plans/settings`、`/plans/ensure-default` 必须声明在 `/plans/{plan_id}` 之前。
- 响应统一沿用现有 `{success, data, error}` 包装；错误用 400/404/409/422。

**修改 `选课工具/backend/main.py`**：挂载 `plans.router`（`prefix="/api"`）。

### P0 · 分析引擎

**新建 `选课工具/backend/plans/analysis.py`**：
- `analyze_plan(plan, settings, iterations) -> PlanAnalysis`，固定随机种子（42）保证可复现；迭代次数取 `settings.plan_analysis_iterations`，须为 1-5000。
- 单课概率：`source=="schedule"` → 1.0；否则 `clamp(remaining/capacity, 0, 1)`；`capacity<=0` → 若 `remaining>0` 取 1.0，否则 0.0。
- 每位学生按概率独立抽选；每次迭代得到一份可选课表。
- 分段：上午 1-4 节、下午 5-8 节、晚上 9-12 节。
- 满课：某天 1-8 节全部被占用的概率。
- 压力公式（可在页面看到并调权重）：
  `day_stress = per_period * 课时数 + early_penalty*(1-2节有课?1:0) + late_penalty*(9-12节有课?1:0) + consecutive_penalty*Σ(每个连续段长度-1) + campus_transfer_penalty*(相邻课校区变化次数)`。
- 自由时间：
  - 午休 = 上午最后一节结束 → 下午第一节开始；晚饭 = 下午最后一节结束 → 晚上第一节开始。
  - 过夜自由 = 当天最后一节结束 → 次日第一节开始 − `sleep_wash_minutes`，结果不小于 0。
  - 任一端无课时该窗口为 `None`，不参与均值/概率。
  - 午觉充足概率 = 午休窗口 ≥ `nap_sufficient_minutes` 的迭代占比（仅统计窗口可得的天）。
- 周次折线：对 `weeks = 1..max_week(items)`，按课程周次过滤后统计每日平均压力与整周总压力；横轴范围由数据推导。
- 冲突：不用概率，直接检测任意两门 item 在至少一周内存在同一天节次重叠，返回 `PlanConflict`。
- 聚合：期望取均值，P80 用 nearest-rank；输出 `notes` 记录解析失败课程、缺失课程等。
- 计算在 `run_in_threadpool` 中执行，避免阻塞事件循环。

**修改 `选课工具/backend/routers/plans.py`**：追加 `GET /api/plans/{plan_id}/analysis`。

### P1 · 前端模拟课表页面

**新建 `选课工具/frontend/src/utils/clientId.ts`**：`getClientId()` 读写 `localStorage` 键 `scuclass.client_id.v1`，优先 `crypto.randomUUID()`，异常时退回时间戳+随机串；不得抛错。

**修改 `选课工具/frontend/src/api/client.ts`**：
- 在基础 `request()` 中统一附加 `X-Client-Id` 请求头（仅前端生成，不涉及敏感信息）。
- 追加类型与函数：`PlanSettings`、`PlanItem`、`Plan`、`PlanSummary`、`DayAnalysis`、`WeekPoint`、`PlanConflict`、`PlanAnalysis`；`fetchPlans`、`createPlan`、`ensureDefaultPlan`、`fetchPlan`、`renamePlan`、`deletePlan`、`duplicatePlan`、`addPlanItem`、`removePlanItem`、`patchPlanItem`、`fetchPlanSettings`、`updatePlanSettings`、`fetchPlanAnalysis`。

**新建 `选课工具/frontend/src/hooks/usePlans.ts`**：React Query hooks（列表、详情、分析、设置）与 mutations；mutation 成功后失效相关 query。沿用 `useCourses.ts` 风格。

**新建 `选课工具/frontend/src/pages/PlansPage.tsx`**：
- 顶部：计划下拉/列表 + 新建、重命名、删除、复制；`ensure-default` 在页面首次加载时调用一次。
- 左侧/主区：复用 `ScheduleGrid` 渲染当前模拟课表；课程按来源/锁定状态区分颜色，冲突课程红色描边。
- 课程项列表：显示课程名/教师/时间/学分/余量；每项提供「锁定」「必选」开关与「移除」。
- 加课：页面内搜索框调用现有 `fetchCourses({keyword, page_size})`，结果下拉列出可选课程，点击加入当前计划；重复/失败给出内联提示。
- 设置面板：12 节起止钟点、睡眠+洗漱总时长、午觉充足阈值、压力权重、学期周数（默认由数据推导）；保存到后端。
- 数据区：每天卡片显示期望课时/P80、期望压力/P80、满课概率、午休/晚餐/过夜自由时间、午觉充足概率；下方用**内联 SVG** 画周次折线图（每日平均压力、整周总压力），不引入图表库。
- 文案必须标注：选中概率为「余量估算」，压力/满课为「自定义模型」。

**修改 `选课工具/frontend/src/components/ScheduleGrid.tsx`**：保持现有调用兼容；新增可选 props（如 `conflictKeys`）用于模拟课表冲突高亮，不改变现有页面行为。

**修改 `选课工具/frontend/src/App.tsx`**：新增受保护路由 `/plans`。

**修改 `选课工具/frontend/src/components/Layout.tsx`**：导航新增「模拟课表」。

### P2 · 课程列表页加入与收尾

**修改 `选课工具/frontend/src/components/CourseCard.tsx`**：新增可选 `onAddToPlan` prop；有回调时显示「加入模拟课表」按钮（不受真实选课按钮的满员/冲突禁用影响，模拟层允许尝试）。

**修改 `选课工具/frontend/src/pages/CoursesPage.tsx`**：工具栏增加目标计划下拉（加载 `fetchPlans`，默认最近计划），选中后课程卡的「加入模拟课表」调用 `addPlanItem`；成功/失败用内联提示。无计划时提示先到「模拟课表」页创建。加课返回「不可选」时，弹出确认框展示原因，用户确认后以 `force=true` 重试；取消则不加入。

**修改 `选课工具/frontend/src/pages/PlansPage.tsx`**（在 s3 成果上补充）：
- 设置面板新增「我的专业」「我的年级」输入；专业可用 `/api/courses/majors` 做 datalist 建议。
- 课程项列表显示「不可选：原因」与「强制加入」标签；分析区展示逐门 `items` 的资格与概率。
- 加课搜索加入失败且返回不可选原因时，提供「强制加入」确认。

**更新摘要 / 报告**（经 omd）：为全部新增/修改文件建立或更新 `summaries/选课工具/...`；写 `tasks/005-模拟课表与分析/report.md`。

### 将修改的文件

- `选课工具/backend/models/schemas.py`
- `选课工具/backend/config.py`
- `选课工具/backend/main.py`
- `选课工具/backend/routers/plans.py`（先创建后追加分析端点）
- `选课工具/frontend/src/api/client.ts`
- `选课工具/frontend/src/components/ScheduleGrid.tsx`
- `选课工具/frontend/src/components/CourseCard.tsx`
- `选课工具/frontend/src/pages/CoursesPage.tsx`
- `选课工具/frontend/src/App.tsx`
- `选课工具/frontend/src/components/Layout.tsx`

### 将创建的文件

- `选课工具/backend/plans/__init__.py`
- `选课工具/backend/plans/weeks.py`
- `选课工具/backend/plans/store.py`
- `选课工具/backend/plans/course_resolver.py`
- `选课工具/backend/plans/analysis.py`
- `选课工具/backend/routers/plans.py`
- `选课工具/backend/tests/__init__.py`
- `选课工具/backend/tests/test_weeks.py`
- `选课工具/backend/tests/test_plan_store.py`
- `选课工具/backend/tests/test_analysis.py`
- `选课工具/frontend/src/utils/clientId.ts`
- `选课工具/frontend/src/hooks/usePlans.ts`
- `选课工具/frontend/src/pages/PlansPage.tsx`
- 摘要与 `tasks/005-模拟课表与分析/report.md`（经 omd）

### 将删除的文件

无。

## §4 约束与注意事项

- **AI 隔离**：不得调用 `/api/courses/select`、`/select-batch`、`/grab/*`；不得引入 LLM。AI 能力属于后续任务。
- **资格与强选**：资格判定是启发式，硬性条件仅课余量与计划内冲突；专业限制靠 `restriction` 文本与 `my_major` 匹配，无法解析时明确提示未校验。`force=true` 只跳过资格判定，不跳过课程存在性校验；强制项在 UI 与分析中必须标注。
- **分析口径**：确定性课表/压力/自由时间按计划全部课程计算；概率类指标中 `forced` 与 `schedule` 来源视为必中（p=1），普通可选课按余量比例，`selectable=false` 且未强制的按 p=0 并标注。
- **契约**：保留既有模型与端点不变；新增字段只追加。所有响应沿用 `{success, data, error}`。
- **存储安全**：Plan 落盘到 `~/.cache/scu-course-tool/plans/`，文件名只含哈希；不记录课程以外个人信息；不写项目目录。
- **会话与隔离**：以 `X-Client-Id`（缺失时回退会话 id）隔离不同浏览器；同一 client_id 的写操作串行化。清除浏览器存储会失去旧计划，需在 UI 说明。
- **并发**：文件写用原子替换 + 每 client 锁；分析为只读、可重复；蒙特卡洛跑在 threadpool。
- **性能**：课程目录复用现有 5 分钟缓存，分析单计划 1000 次迭代应在 1 秒量级；避免在循环内重复请求教务。
- **错误处理**：损坏存储改名保留并回退空状态；重复课程 409；未知课程 422；无计划 404；解析失败写入 `notes` 并在 UI 显示。
- **周次降级**：`parse_weeks` 失败时 `weeks=[]`，分析按「全学期」计入并在 `notes` 标注，不能假装已解析。
- **依赖**：不新增前端依赖（折线图用内联 SVG）；后端测试优先用标准库 `unittest`，如确需新增依赖须先停下报告。
- **样式**：沿用现有内联样式与配色，不引入 UI 框架。
- **文档通道**：摘要与报告只经 `omd edit begin/commit` 写入，不直接改影子目录。

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 |
|------|---------|--------|---------|
| `backend/models/schemas.py` | ~240 | +140 ~ +180 | 380 ~ 420 |
| `backend/config.py` | ~60 | +45 ~ +65 | 105 ~ 125 |
| `backend/plans/weeks.py` | 0 | +80 ~ +110 | 80 ~ 110 |
| `backend/plans/store.py` | 0 | +170 ~ +220 | 170 ~ 220 |
| `backend/plans/course_resolver.py` | 0 | +70 ~ +100 | 70 ~ 100 |
| `backend/plans/analysis.py` | 0 | +230 ~ +300 | 230 ~ 300 |
| `backend/plans/eligibility.py` | 0 | +60 ~ +90 | 60 ~ 90 |
| `backend/routers/plans.py` | 0 | +280 ~ +360 | 280 ~ 360 |
| `backend/main.py` | ~120 | +2 | ~122 |
| `backend/tests/*.py` | 0 | +280 ~ +360 | 280 ~ 360 |
| `frontend/src/utils/clientId.ts` | 0 | +25 ~ +40 | 25 ~ 40 |
| `frontend/src/api/client.ts` | ~330 | +140 ~ +180 | 470 ~ 510 |
| `frontend/src/hooks/usePlans.ts` | 0 | +130 ~ +170 | 130 ~ 170 |
| `frontend/src/pages/PlansPage.tsx` | 0 | +470 ~ +620 | 470 ~ 620 |
| `frontend/src/components/ScheduleGrid.tsx` | ~180 | +25 ~ +45 | 205 ~ 225 |
| `frontend/src/components/CourseCard.tsx` | ~180 | +15 ~ +30 | 195 ~ 210 |
| `frontend/src/pages/CoursesPage.tsx` | ~420 | +70 ~ +110 | 490 ~ 530 |
| `frontend/src/App.tsx` / `Layout.tsx` | ~180 | +8 | ~188 |

合计源码净增约 **2200 ~ 2900 行**（不含摘要/报告）。**代码量漂移警报**：实际偏离估算 ≥30% 必须逐文件核对并停下报告。

## §6 关键质量要求

- **可解释**：分析返回的每个派生指标都能在 `PlanSettings` 中找到参数来源；UI 展示公式说明与「估算/自定义模型」标注。
- **可复现**：固定随机种子后，同一计划与设置的两次分析结果一致。
- **幂等**：`ensure-default` 多次调用只生成一次；同一计划重复添加同一课程返回 409。
- **隔离**：不同 `client_id` 的数据互不影响；同一 client 并发写不丢数据。
- **降级**：存储损坏、周次解析失败、课程快照缺失均不导致 500，必须有明确提示。
- **资格可解释**：每门课的 `selectable` 与 `reasons` 必须来自可复述的规则（余量、冲突、专业文本匹配、选课方式），不能是无来源的黑盒判断。
- **类型严格**：前端满足现有 `tsconfig` 约束；后端 Pydantic 校验范围（节次 1-12、阈值非负、迭代次数有界）。
- **无越界**：不触碰真实选课、抢课、登录与代理逻辑。

## §7 疑问

方案打磨阶段已与用户确认以下决策，无遗留模糊点：

- 页面范围：模拟课表 + 全部分析一次落地（用户明确选择「课表+全部分析」）。
- 加课入口：模拟课表页内搜索加入、课程列表页加入、真实课表首次自动预置（用户多选 + 自定义补充）。
- 存储：后端持久化（用户选择），实现上用 `X-Client-Id` 保证跨重启可读。
- 锁定/必选：纳入阶段 1（用户选择）。
- 选中概率：`remaining/capacity` 余量启发式（用户选择）。
- 呈现：期望值 + 风险分位（用户选择）；满课概率保留为风险指标，定义 1-8 节全占。
- 作息：两个课间窗口（午休、晚餐）+ 当天末节→次日首节的过夜窗口，扣除睡眠+洗漱（用户说明）。
- 周次折线：解析 `week_desc` 得到周次，横轴按数据推导（用户选择）。
- 压力：可解释加权公式，权重页面可配（用户选择）。
- 资格与专业：模拟工具需考虑不可选情况，并让用户在设置中填写专业/年级（用户在实现中追加）。
- 强制加入：支持 `force` 无视资格限制强选，用于避免误判与方案对比；课程必须真实存在（用户在实现中追加）。
- 工具可用性实测：实现完成后由独立 subagent 实际操作，尝试构造「晚上没课」「最少早八」「最有趣课程」等目标；「最有趣」缺评分数据时按代理指标并报告数据缺口（用户在实现中追加）。
- 实现层默认决策（不改语义）：12 节默认作息、睡眠+洗漱 540 分钟、午觉阈值 60 分钟、蒙特卡洛 1000 次、种子 42；均可在页面或配置调整。

## §8 测试流程

后端测试用标准库 `unittest`，在 `选课工具/backend` 下执行 `python -m unittest discover -s tests -v`；不依赖真实教务，网络调用全部 monkeypatch。

| 用例 | 操作 | 通过标准 |
|------|------|---------|
| T1 周次解析 | `test_weeks.py` 覆盖 `1-16周`、`1-8,10-16周`、`单/双周`、全角、无「周」、空串、乱文本 | 正确周次集合；失败返回 `([], False)` |
| T2 存储 CRUD | `test_plan_store.py` 用临时目录，覆盖创建/重命名/复制/删除/加课/删课/锁定、原子写、损坏 JSON 恢复、两个 client 隔离 | 全部断言通过；损坏文件被改名保留 |
| T3 分析正确性 | `test_analysis.py` 覆盖 p=1/p=0、单日满课判定、压力权重、午休/晚餐/过夜窗口、周次过滤、固定种子复现 | 数值与手算预期一致（允许浮点误差） |
| T4 后端 API | 以 TestClient + monkeypatch resolver/store 验证计划 CRUD、重复 409、未知课程 422、设置读写、分析端点 | 状态码与响应结构符合契约 |
| T5 前端构建 | `cd 选课工具/frontend && npm run build` | `tsc -b` 无错误，Vite 构建成功 |
| T6 Lint | `cd 选课工具/frontend && npm run lint` | 0 error |
| T7 页面联调（可离线） | 启动 `./start.sh`；无真实登录时用 mock/last-known 数据或仅验证空状态 | 计划 CRUD、加减课、设置、图表渲染无控制台报错；登录不可达时记录遗留 |
| T8 越界检查 | `git diff` + `grep -rn "select\\|grab\\|openai" 新增文件` | 未新增真实选课/LLM 调用；未改动既有选课/抢课逻辑 |
| T9 摘要同步 | `omd summary dump --sub 选课工具` | 新增/修改文件摘要可读出且与实现一致 |
| T10 资格与强选 | 单元测试覆盖 remaining=0、专业限制匹配/不匹配、未设置专业、计划内冲突、`force=true` 跳过资格、未知课程即使 force 仍 422 | 判定与原因符合 §3；强选不伪造课程 |
| T11 工具可用性实测 | 全新上下文 subagent 通过 API/UI 构造「晚上没课」「最少早八」「最有趣课程」与强选不可选课程 | 输出可用性报告：目标是否达成、缺口与歧义；不改代码 |

### 进入下一阶段的强制前置条件

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| s1 后端基础 | T1、T2、T4（CRUD/设置部分）通过；摘要更新 | 修正后重跑 |
| s2 分析引擎 | T3、T4（分析部分）通过；摘要更新 | 修正后重跑 |
| s3 前端页面 | T5、T6 通过；PlansPage 可渲染 mock 数据 | 修正后重跑 |
| s4 集成收尾 | T7 有结果或遗留说明；T8、T9 通过；report.md 完成 | 补齐后提交 |

## §9 提交约束

源码、后端/前端摘要与实现报告必须捆绑在同一提交内，由 s4 的 `sub_repo` 门禁执行 `git add -A` 与 `git commit`（子仓库为项目根 `.`）。不提交 `.omd/`、`node_modules/`、`dist/`、`__pycache__/`、后端运行缓存或测试临时文件。

## §10 实施者打勾 checklist

- [ ] §3 P0 新增模型与既有契约兼容，未改动既有模型字段
- [ ] §3 P0 `weeks.py` 解析失败显式返回失败，不猜测
- [ ] §3 P0 `store.py` 落盘在项目外，原子写 + 每 client 锁 + 损坏恢复
- [ ] §3 P0 `ensure-default` 幂等，仅首次生成「当前课表」
- [ ] §3 P0 计划 CRUD/加删课/锁定/设置端点齐全，错误码正确
- [ ] §3 P0 `analysis.py` 固定种子、概率口径、压力公式、三类窗口、周次折线符合 §7
- [ ] §3 P1 PlansPage 展示课表、课程项、设置、每日数据与 SVG 周次折线
- [ ] §3 P1 课表页内搜索加课；课程列表页可加入目标计划
- [ ] §3 P1 冲突课程有高亮；概率/压力有「估算/自定义模型」标注
- [ ] §3 eligibility.py 实现硬性不可选、专业启发式与软提示，force 只跳过资格
- [ ] §3 设置面板可填专业/年级，课程项与分析展示不可选原因与强制标签
- [ ] §4 未新增真实选课/LLM 调用，未改既有选课/抢课流程
- [ ] §8 T1–T11 已执行并记录，T7 有结果或遗留说明，T11 有可用性报告
- [ ] §9 报告完成，提交由 sub_repo 门禁触发
