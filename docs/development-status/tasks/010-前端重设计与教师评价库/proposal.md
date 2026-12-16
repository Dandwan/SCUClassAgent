# 010 — 前端重设计与教师评价库

## §1 概述

按已完成的独立静态 Demo（`/tmp/scu-frontend-redesign/`，可用 `python3 -m http.server 4181` 预览）全面重做选课工具前端，并接入教师评分与评价库。Demo 是视觉与交互的唯一参照，真实实现必须保留现有全部业务能力，不能为了换皮而丢功能。

重设计采用 Apple / Google 风格：中性白底、`#0b57d0` 蓝色主色、系统字体、16px 卡片、胶囊按钮、细边框与克制阴影；使用 CSS 变量 + 独立 CSS 文件，不引入 UI 框架或新依赖。主要页面：

- 概览：统计卡、下周课表预览、今日安排、快捷操作、数据状态。
- 可选课程：瘦高流媒体式课程卡片，卡片内含完整信息、余量/概率条和铺满卡宽的周内时段小课表；点击教师名查看教师评价，课程卡显示评分徽标。
- 我的课表：周视图 / 列表视图，课程块显示教室，点击进入课程详情（含评价摘要）。
- 模拟课表：课表网格、冲突描边、可配置双轴统计图、默认折叠的每节课详情、一键选课、版本历史；分析设置迁移到设置页。
- 评价库：教师 / 课程搜索、均分与评价数、点名/给分/考核分布、评价正文分页、未导入引导。
- 登录页：沿用 Shadow DOM 登录与凭据自动填充逻辑，按新视觉重做。
- 设置：AI 上游 / 模拟课表分析 / 评价数据 三个页签；评价数据支持 zip 导入、启用、停用、删除。
- 全局 AI 侧边栏：桌面端默认打开并挤压页面内容，移动端覆盖；开关状态持久化；未配置上游时发送按钮变为「设置 API」，未填写基本要求时变为「填写基本信息」并展开基本要求栏。

教师评价数据侧与接口细节以 `teacher-rating/docs/integration-proposal.md` 为准：后端新增 `backend/ratings/` 与 `/api/ratings/*`，前端新增评价库与评分组件，AI 新增只读评价工具。评价数据不内置，由用户在设置页导入并启用；课程只展示均分与评价，不展示考勤频率。

### ⚠️ 本任务的核心风险与警告

- ⚠️ 前端重设计涉及几乎所有页面与组件。任何为了视觉而删除选课、抢课、批量选课、验证码、计划 CRUD、版本回滚、登录、AI 对话或一键选课能力的实现都必须停下报告。
- ⚠️ AI 侧边栏挤压布局会改变 `Layout` 结构。必须保证移动端不横向溢出、桌面端内容不被遮挡，并且 AI 开关状态可持久化。
- ⚠️ 评价数据导入是用户上传的 zip。必须做大小限制、文件白名单、路径穿越/符号链接拒绝、sha256 与行数校验；失败不得覆盖旧数据。
- ⚠️ 评价正文已脱敏，不得从其他来源补 `owner` 或用户身份，不得把原始数据打包回传或写入项目目录。
- ⚠️ 统计图的日 / 时段 / 统计量组合必须来自真实计划数据；不得使用 Demo 的假数据，也不得把随机数写进图表。
- ⚠️ 现有 `PlanSettings` 与设置保存合并逻辑必须保留；分析设置迁移后不能出现两个表单互相覆盖。

## §2 触发停下报告的红线

- 任何新增第三方前端依赖、引入 UI 框架、或把 CSS 全部继续写内联样式的设计，立即停下报告。
- 任何丢失现有选课/抢课/一键选课/验证码/登录/计划版本/AI 对话能力的改动，立即停下报告。
- 评价数据导入若缺少大小限制、文件白名单、路径穿越防护或 sha256/行数校验，立即停下报告。
- 把真实选课/抢课端点注册进 AI 工具、或让 AI 自动提交选课，立即停下报告。
- 评价数据未启用时若接口抛异常、页面报错或课程卡留下空白占位，立即停下报告。
- 课程页展示考勤频率，或把评价分布变成固定阈值（如「给分高 = 某比例」），立即停下报告。
- 前端 `npm run build` 或 `npm run lint` 失败、后端测试失败且未修复，不得进入下一阶段。
- 预计代码量偏离 §5 估算 30% 及以上时，逐文件核对并停下报告。

## §3 文件变更指导

优先级 P0 必须完成，P1 同阶段内完成，P2 有余力再做。实施按 route.toml 的阶段逐段推进，不得跨阶段提前修改后续阶段核心文件。

### 前端：设计系统与壳

- `frontend/src/index.css`（P0）：删除 Vite 模板与暗色模式，改为设计 token、reset、字体、基础排版、按钮/标签/卡片等共享类。
- `frontend/src/App.css`（P0）：删除模板动画与演示样式；如无用途可直接清空或删除引用。
- 新增 `frontend/src/styles/layout.css`（P0）：顶栏、导航、页面容器、响应式、AI 挤压布局、遮罩/弹窗基础。
- 新增 `frontend/src/styles/pages.css`（P0）：概览、课程卡、课表、模拟课表、评价库、登录、设置等页面级样式。可以从 Demo 的 `styles.css` 拆分移植，类名可调整但视觉必须一致。
- `frontend/src/main.tsx`（P0）：引入 `index.css` 与新样式文件；保持现有 QueryClient/ErrorBoundary 逻辑。
- `frontend/src/App.tsx`（P0）：新增 `/ratings` 路由（先接占位页面，评价库页面阶段替换）；保持登录守卫。
- `frontend/src/components/Layout.tsx`（P0）：新顶栏（品牌、概览/可选课程/我的课表/模拟课表/评价库/设置、打开教务处、AI 助手、退出登录、抢课状态栏）；AI 侧边栏改为桌面端挤压、移动端覆盖；开关状态写入 `localStorage` 并默认打开；保留退出登录与打开教务处的现有行为。
- `frontend/src/components/AiSidebar.tsx`（P0）：新视觉；桌面端参与布局而非 fixed 覆盖；按当前启用上游决定发送按钮为「设置 API」（点击跳转 `/settings` 并定位 AI 上游）；按基本要求是否填写决定「填写基本信息」（点击展开基本要求栏，不改变原折叠按钮行为）；保留消息流、工具卡、askUser、清空会话、停止流式。
- `frontend/src/components/BasicRequirementsForm.tsx`、`ChipEditor.tsx`（P0）：改用新样式类，保留字段、默认值、保存合并与错误提示。
- `frontend/src/components/GrabTaskBar.tsx`（P1）：按新顶栏样式重做，保留 3 秒轮询、任务详情与验证码入口。

### 前端：页面与课程卡

- `frontend/src/pages/DashboardPage.tsx`（P0）：按 Demo 重做统计卡、课表预览、今日安排、快捷操作、数据状态；数据全部来自现有 hooks，不使用假数据。
- `frontend/src/pages/CoursesPage.tsx`（P0）：课程卡网格、搜索/筛选/排序/分页/全量同步/余量刷新；保留选课、批量选课、抢课、验证码、目标计划选择、「＋模拟课表」与强选确认；页面结构按 Demo 的 toolbar + 卡片网格。
- `frontend/src/components/CourseCard.tsx`（P0）：瘦高卡片；课程名、课程号/班号/教师、学分、考核、类别、时间（节次+钟点）、校区/教学楼/教室、周次、余量/概率、周内时段小课表（本课程/已选/冲突三态）、选课/加入模拟课表/详情；已选与冲突状态可见。
- `frontend/src/components/FilterBar.tsx`（P0）：新筛选条（模式、关键词、院系、类别、校区、仅有余量、隐藏冲突、重置），保留原有级联与回调。
- `frontend/src/pages/SchedulePage.tsx`、`frontend/src/components/ScheduleGrid.tsx`（P0）：新周视图/列表视图；课程块显示课程名、教室，冲突红色描边；点击课程进入详情。
- `frontend/src/pages/PlansPage.tsx`（P0）：课表网格、冲突并排、双轴可配置统计图、默认折叠的每节课详情、一键选课、版本历史；移除分析设置表单；保留计划 CRUD、复制、重命名、删除、添加课程搜索、强选、锁定/必选/预制、回滚、一键选课确认与验证码。
- `frontend/src/pages/LoginPage.tsx`（P0）：新视觉（左侧品牌区 + 右侧登录卡）；保留 Shadow DOM 渲染、表单拦截、轮询、凭据多账号/自动填充/删除/清空、风险提示。
- `frontend/src/pages/SettingsPage.tsx`（P0）：三页签「AI 上游 / 模拟课表分析 / 评价数据」；AI 上游保留全部 CRUD/启用/测试；模拟课表分析迁移 12 节作息、换校区用时、睡眠/午觉阈值并保留设置合并；评价数据页签接评价后端（导入 zip、状态、启用/停用、删除、统计）。
- 新增 `frontend/src/pages/RatingsPage.tsx`（P0）：搜索框、教师/课程 Tab、数据状态、结果卡片、未导入引导、空状态。
- 新增 `frontend/src/components/RatingBadge.tsx`（P0）：课程卡评分徽标；无数据不渲染。
- 新增 `frontend/src/components/RatingDrawer.tsx`（P0）：教师/课程评价抽屉；均分、评价数、分布、评价分页、教师/课程互相跳转；课程不展示考勤。
- 新增 `frontend/src/hooks/useRatings.ts`（P0）：status、search、detail、resolve-batch 查询与缓存；课程列表按 `course_code+seq_code` 批量解析并缓存；数据未启用时不请求详情。
- `frontend/src/api/client.ts`（P0）：新增评分类型与函数、计划周序列类型与请求函数；保持现有 API 不变。
- `frontend/src/hooks/usePlans.ts`（P1）：新增/接入计划周序列查询，失效键与计划/分析一致。

### 后端：计划周序列（统计图数据）

- 新增 `backend/plans/series.py`（P0）：从计划项、设置与周次计算确定性周序列；输入 day（all/1..7）、period（all/morning/afternoon/evening）、metric（stress/periods/full_probability），输出每周值；`all` 为各天/各窗口平均值；复用分析与压力公式口径，不访问教务、不使用随机数。
- `backend/models/schemas.py`（P0）：新增周序列响应模型。
- `backend/routers/plans.py`（P0）：新增只读 `GET /api/plans/{plan_id}/series`，返回指定组合或全部组合；需登录；不写计划。
- `backend/tests/test_plan_series.py`（P0）：覆盖日/时段/统计量、空计划、周次过滤、确定性、与压力公式一致性。

### 后端：教师评价库

严格按 `teacher-rating/docs/integration-proposal.md` 实现：

- `backend/config.py`（P0）：`RATINGS_DIR`、`RATINGS_MAX_ZIP_MB`。
- 新增 `backend/ratings/__init__.py`、`normalize.py`、`loader.py`、`matcher.py`、`store.py`（P0）：从 `teacher-rating/scripts/build_profiles.py` 移植归一化/学院映射；加载与校验 manifest、sha256、行数；建索引；单例状态、启用开关、导入/删除。
- `backend/main.py`（P0）：注册 `routers.ratings`。
- 新增 `backend/routers/ratings.py`（P0）：status / import / toggle / delete / teachers 搜索 / teacher detail / courses 搜索 / course detail / resolve / resolve-batch；`key` 用查询参数。
- `backend/models/schemas.py`（P0）：评价状态、摘要、详情、解析结果模型；不暴露原始文件。
- `backend/ai/agent.py`（P0）：新增 `search_teacher_ratings`、`get_teacher_rating`、`get_course_ratings`、`search_reviews` 只读工具；数据未启用返回可读错误；注册表仍不含 select/grab。
- `backend/ai/prompt.py`（P0）：加入简短评价库说明（枚举含义、无硬阈值、未导入时告知用户去设置页），不突破 `MAX_PROMPT_CHARS`。
- 测试：`test_ratings_normalize.py`、`test_ratings_loader.py`、`test_ratings_matcher.py`、`test_ratings_api.py`、`test_ai_agent.py` / `test_ai_prompt.py` 更新（P0）。所有测试用临时目录与临时 zip，不使用 `teacher-rating` 的真实用户数据。

### 将删除的文件

- 无可删除的业务文件。Vite 模板中的 `App.css` 演示样式可清空或删除引用；`assets/hero.png` 等模板资源如未使用可保留。

## §4 约束与注意事项

- 视觉以 Demo 为准；布局、间距、色彩、圆角、阴影、响应式断点保持一致。Demo 路径：`/tmp/scu-frontend-redesign/`（`index.html`、`styles.css`、`app.js`）。Demo 里的假数据只作视觉参照，真实页面必须用现有 hooks/接口数据。
- 所有样式走 CSS 变量 + 独立 CSS 文件；不新增第三方依赖，不引入 Tailwind/组件库，不使用外部字体。
- AI 侧边栏桌面端默认打开、`localStorage` 记住开关、挤压页面（`margin-right` 或等价布局）；≤900px 改为覆盖式，关闭状态同样持久化。打开教务处的现有行为（`window.open` 到本地代理）保留。
- AI 发送按钮判定：存在启用上游才算「API 已配置」；`my_major`、`my_grade`、`campus` 三者均非空才算「基本信息已填写」。未配置时点击跳转 `/settings` 并定位 AI 上游页签；未填写时展开基本要求栏（原 summary 折叠按钮仍可自由开关）。
- 课程卡中的周内时段小课表：本课程用类别色，已选的其他课程用浅绿，冲突用红色描边；只标冲突格，不整卡/整块填红。已选与冲突状态必须有徽标、按钮禁用和计数提示。
- 模拟课表统计图：最多两类统计量、最多 4 条曲线；左右轴分别显示各自指标真实量程（压力 0–100、课程量 0–12、满课概率 0–100%）；折线/柱状切换；悬停显示每周原始值；图例可删除；数据来自 `/series`。
- 设置页分析表单保存时以服务端最新设置为底，只覆盖本表单字段（periods、campus_transfer_minutes、sleep_wash_minutes、nap_sufficient_minutes），不得覆盖基本要求字段；`BasicRequirementsForm` 的既有合并逻辑保持。
- 分析设置迁移后，模拟课表页只读展示当前作息/换校区用时，不再提供编辑。
- 评价库：评价数据不内置，默认未导入；未导入或停用时所有入口优雅降级；课程不展示考勤频率；评分徽标无数据不渲染；教师名与课程卡点击进入评价抽屉；课程详情含评价摘要。
- 评价导入：限制 zip 大小；仅 manifest/teachers/courses/evaluations 四个文件；拒绝路径穿越、绝对路径、符号链接；校验 schema_version、sha256、行数；失败回滚；数据目录项目外；不得回传原始文件。
- AI 评价工具只读；数据未启用返回错误对象；不设硬阈值，由模型结合分布与评价正文判断；AI 仍然不能真实选课/抢课。
- 保留所有现有测试与接口语义；`PlanSettings` 新增字段带默认值，旧 JSON 兼容。前端 TypeScript 严格类型。
- 不修改登录代理、抓取、抢课、缓存、一键选课真实提交等后端流程；一键选课仍只由用户手动确认触发。
- 测试与临时数据放项目目录外；不在项目内写缓存、样本数据或截图。

## §5 代码量估计

| 区域 | 估计变化 |
|------|---------|
| 前端设计系统 / 样式 / 布局 / AI 侧栏 | +1,900 |
| 概览、课程、课表、模拟课表、登录、设置页面重写 | +3,200 / -2,500（以重写为主） |
| 评价库页面、抽屉、徽标、hooks、API | +1,200 |
| 后端 ratings 包 / 路由 / 导入校验 / 匹配 | +1,700 |
| 计划周序列与接口 | +280 |
| AI 评价工具与提示词 | +350 |
| 后端测试 | +800 |
| 合计净增 | 约 +9,000 行 |

**代码量漂移警报**：实际净增偏离 30% 及以上时逐文件核对并停下报告。

## §6 关键质量要求

- 视觉与 Demo 一致：字体层级、间距、圆角、细边框、蓝色主色、语义色、卡片密度、响应式断点；不出现 Vite 模板样式或旧蓝色导航条残留。
- 所有现有交互必须可复现：选课/批量/抢课/验证码、课程筛选与分页、计划 CRUD/版本回滚、一键选课确认/进度/取消、登录/自动填充、AI 对话/工具卡/askUser。
- 评价数据未启用时课程卡不显示徽标、教师名不可点开评价、评价库显示引导；导入后立即出现徽标与教师入口。
- 评价导入校验失败给出可读错误，旧数据不受影响；删除/停用后前端状态立即更新。
- AI 工具结果裁剪；未启用数据返回错误字符串而非异常；提示词长度受限。
- 统计图对空计划、无周次、单一时段、冲突计划都能给出可读结果；不崩溃、不显示 NaN。
- 所有后端新逻辑有单元测试；前端以 `npm run build`、`npm run lint` 与手工验证为准（前端暂无单测框架，需在报告写明遗留）。
- 响应式：1440、1024、390 三档无横向溢出；AI 桌面挤压、移动覆盖。

## §7 疑问

无遗留模糊点。用户已提前确认方案并授权自动流程。实施中默认：

- Demo 是视觉与交互参照；真实数据替换假数据。
- AI 侧边栏桌面挤压、移动覆盖；默认打开并记住开关。
- 基本要求是否填写的判定为 `my_major`、`my_grade`、`campus` 三者均非空。
- 统计图的「整周 / 整天」为各天/窗口平均；压力与课程量按计划项确定性计算，满课概率为各时段覆盖概率的乘积近似。
- 评价数据由用户导入，不内置；课程不展示考勤；AI 不设阈值。

## §8 测试流程

- 后端：在 `选课工具/backend` 运行现有 unittest 全套；新增 ratings/loader/matcher/import/series/AI tools 测试；所有网络与数据目录 mock/临时目录。
- 前端：`cd frontend && npm run build`、`npm run lint`；逐步用手工/Playwright 在 1440、1024、390 检查页面与弹层。
- 评价导入：用临时 zip 构造正常、超大、损坏、路径穿越、缺文件、sha256 错误用例；确认失败回滚。
- 评价匹配：精确、体育前缀、同名跨学院、无数据；批量解析与详情分页。
- 统计图：日/时段/统计量组合、左右轴、折线/柱状、悬停、最多两类统计量限制、空计划。
- AI：工具注册表自检不含 select/grab；未启用数据错误；prompt 长度与评价说明。
- 最终检查 `git status`，确认无测试残留、无项目内评价数据、无 Demo 临时文件；提交时 sub_repo 为 `.`。

## §9 提交约束

代码变更、摘要更新、被依赖关系修复、交接记录必须捆绑在同一提交内。最后阶段不手工 commit，由 `sub_repo` 门禁在项目根执行提交；提交失败不得推进。前端无单元测试框架的遗留必须在实现报告中明确写出。

## §10 实施者打勾 checklist

- [ ] 前端设计系统与 Demo 视觉一致，旧 Vite 模板样式与蓝色导航条已移除。
- [ ] 所有页面保留原有选课/抢课/批量/验证码/登录/计划/回滚/AI 对话能力。
- [ ] AI 侧栏默认打开、状态持久化、桌面挤压、移动覆盖；条件发送按钮按真实状态工作。
- [ ] 模拟课表双轴统计图来自真实 `/series` 数据，支持日/时段/统计量、折线/柱状、悬停与两类统计量限制。
- [ ] 分析设置已迁移到设置页，保存合并不会覆盖基本要求。
- [ ] 评价数据可导入/启用/停用/删除，校验失败回滚；未启用时所有入口优雅降级。
- [ ] 课程卡评分徽标、教师名点击、课程详情评价、评价库搜索/详情/评价分页均可用；课程不显示考勤。
- [ ] AI 评价工具只读、无硬阈值、未启用返回可读错误；工具表仍无 select/grab。
- [ ] 后端 unittest、前端 build/lint 通过；1440/1024/390 无横向溢出。
