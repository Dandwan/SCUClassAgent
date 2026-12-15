# Proposal 003 — 补全数据获取与选课功能

## §1 概述

将 scrapers 从猜测式 API 端点升级为已验证的教务系统真实端点，补全可选课程的多模式切换（自由选课/方案选课/系任选课/校任选课）和筛选功能（课程类别、开课院系），实现选课提交的完整链路（验证码校验 + 表单提交），并将全量课程数据通过分页接口分批返回以提升首屏速度。

**⚠️ 本任务的核心风险与警告**：
- ⚠️ 选课提交需要 tokenValue 参数，该值来自教务选课父页面的隐藏字段。如果教务系统修改了 tokenValue 的生成方式，提交链路可能不可用
- ⚠️ 自由选课 API 返回 7147 门课程（5.5MB JSON），后端内存缓存需留意 OOM 风险。单 worker 多请求并发时无关，但需确保缓存键隔离
- ⚠️ 多模式切换意味着后端需要支持 4 套不同的教务 API，前端需要 4 套 Tab，如果某种模式 API 变更，仅影响该模式
- ⚠️ 课程类别和开课院系的筛选依赖于教务下拉菜单选项。如果教务新增/删除选项，前端下拉菜单会不同步——需从教务页面动态获取选项列表（或定期同步）

## §2 触发停下报告的红线

以下情况发生时必须停下并报告，不得继续硬推：

| 红线 | 触发条件 | 严重度 |
|------|---------|--------|
| **教务 API 500 持续** | 连续 3 次调用教务 API 返回 500，且非参数问题 | 🔴 阻断 |
| **选课提交失败无法定位** | `checkInputCodeAndSubmit` 返回非 ok/non-logout 错误且无法从响应定位原因 | 🔴 阻断 |
| **数据量 OOM** | 后端加载全量课程后内存增长 >500MB 或请求超时 >30s | 🔴 阻断 |
| **分页未生效** | 分页参数传入但返回全量数据（P2 但用户体验严重下降） | 🟡 重大 |
| **筛选选项为空** | 课程类别/开课院系下拉菜单获取失败，用户无法使用筛选 | 🟡 重大 |
| **API 签名变更** | 教务 API 响应字段结构与预期完全不符（非新增字段，而是核心字段缺失） | 🔴 阻断 |
| **筛选编号不同步** | 教务系统修改院系代码或类别代码时，因前端实时解析 `<select>` 而非硬编码，会自动同步——但需确保所有编号均来自 §3.B.3 动态获取 | ⚪ 轻微 |

以下情况可以 "声明遗留" 继续（不应停下）：
- 某种选课模式（如重修选课/复修选课）暂不接入——可先声明未实现
- 单个课程的课余量显示 -15（负数为教务正常现象，表示超额选课）
- 筛选下拉菜单中缺少个别院系选项（教务侧新增）

## §3 文件变更指导

### P0（必须最先完成，阻塞后续变更）

#### §3.A.1 重写 `backend/scraper/schedule.py` [P0]

**变更方向**：将课表数据源从猜测的 `courseCurriculum/searchCurriculum/callback` 改为已验证的 `GET /student/courseSelect/thisSemesterCurriculum/callback`。该端点返回 JSON `{allUnits, xkxx, dateList}`，其中 `dateList[].selectCourseList[]` 包含详细课程信息。

**关键映射**（教务 JSON → ScheduleCourse）：
- `id.coureNumber` → `course_code`
- `id.coureSequenceNumber` → `seq_code`
- `courseName` → `name`
- `attendClassTeacher`（去除末尾 `*`） → `teachers`
- `unit` → `credit`（注意：部分课程 unit 为 0，此时回退到 dateList 的学分汇总）
- `timeAndPlaceList[].classDay` → `weekday`
- `timeAndPlaceList[].classSessions` → `start_period`
- `timeAndPlaceList[].continuingSession` → `duration`
- `timeAndPlaceList[].campusName` → `campus`
- `timeAndPlaceList[].teachingBuildingName` + `classroomName` → `classroom`（拼接）
- `coursePropertiesName` → 暂不映射到 ScheduleCourse（因模型无此字段，但可作为扩展）
- `selectCourseStatusName` → 暂不映射（"置入"等状态对课表展示不关键）

**约束**：
- 保留现有缓存机制（5 分钟 TTL，per-client 键）
- 保留 `_parse_teaching_time` 作为回退（当 timeAndPlaceList 为空时的兜底）
- 后端不再需要逐课程查询 API——单次调用即可获取全部课表
- 删除对旧 API `courseCurriculum/searchCurriculum/callback` 的引用

#### §3.A.2 重写 `backend/scraper/courses.py` [P0]

**变更方向**：将可选课程爬取器改为调用已验证的教务端点。支持 4 种选课模式，每种对应不同 API：

| 模式 | API 路径 | method | 关键参数 |
|------|---------|--------|---------|
| `free` (自由选课) | `POST /student/courseSelect/freeCourse/courseList` | POST form | `fajhh`, `searchtj`, `kclbdm`, `kclbdm2`, `xq`, `jc` |
| `plan` (方案选课) | `POST /student/courseSelect/planCourse/courseList` | POST form | `fajhh`, `jhxn`, `kch`, `kcm`, `kxh`, `kclbdm`, `kclbdm2`, `kzh`, `xqh`, `xq`, `jc` |
| `depart` (系任选课) | `POST /student/courseSelect/departCourse/courseList` | POST form | `fajhh`, `searchtj`, `kclbdm`, `kclbdm2`, `xq`, `jc` |
| `school` (校任选课) | `POST /student/courseSelect/schoolCourse/courseList` | POST form | 与 depart 类似 |

**关键映射**（自由选课 JSON → CourseInfo）：
- `kch` → `course_code`
- `kxh` → `seq_code`
- `kcm` → `name`
- `skjs`（去除末尾 `*`） → `teachers`
- `xf` → `credit`
- `kslxmc` → `exam_type`
- `kkxsjc` → `department`
- `kclbmc` → 新增字段 `course_category`（需更新 CourseInfo 模型）
- `kkxqm` → `campus`
- `jxlm` + `jasm` → `classroom`（拼接）
- `bkskrl` → `capacity`
- `bkskyl` → `remaining`（允许负值）
- `skxq` → `weekday`（需构造 TimeSlot）
- `skjc` → `start_period`
- `cxjc` → `duration`
- `zcsm` → 可存为时间描述

**约束**：
- `fetch_available_courses(client, mode="free", force_refresh=False, **filters)` 新签名
- 函数内部缓存按 `{client_id}_{mode}` 键隔离，避免模式切换时混用
- POST 请求需要带 `Content-Type: application/x-www-form-urlencoded` 和 `X-Requested-With: XMLHttpRequest` 头
- **筛选参数透传原则**：当 filters 中有教务原生支持的参数（`kclbdm`, `kclbdm2`, `kkxsh`, `xqh` 等），**先透传到教务 API**（减少返回数据量），再在返回结果上做二次过滤（keyword/teacher 等非原生参数）。**所有透传的编号值（如 kclbdm="0"、kkxsh="888"）均来自 §3.B.3 实时解析的 `<select>` 选项，不硬编码任何编号**
- 删除旧的三种策略尝试逻辑（`_try_api_list`, `_try_html_parse`），仅保留新端点调用
- 保留 `_parse_teaching_time` 作为兜底解析
- 保留 5 分钟 TTL 缓存

#### §3.A.3 更新 `backend/models/schemas.py` [P0]

**变更方向**：
- `CourseInfo` 新增字段：
  - `course_category: str = ""` — 课程类别名称（如"国家统一课"、"通识模块-人文与艺术"）
  - `course_category_code: str = ""` — 课程类别代码
  - `selection_mode: str = ""` — 选课方式（"直选式"/"志愿式"）
  - `restriction: str = ""` — 选课限制说明
- `CourseFilter` 新增字段：
  - `mode: str = "free"` — 选课模式（free/plan/depart/school）
  - `department: Optional[str] = None` — 开课院系筛选
  - `course_category: Optional[str] = None` — 课程类别筛选
  - `page: int = 1` — 分页页码
  - `page_size: int = 50` — 每页条数
- `ScheduleCourse` 新增可选字段：
  - `course_property: str = ""` — 课程属性（必修/选修）
  - `course_category: str = ""` — 课程类别
  - `status: str = ""` — 选课状态（置入/选课）
- 新增模型：
  - `SelectCourseRequest`: `course_code`, `seq_code`, `token_value`, `input_code` 等
  - `FilterOptions`: `departments: list[dict]`, `categories: list[dict]` 等
  - `PaginatedResponse[T]`: `items: list[T]`, `total: int`, `page: int`, `page_size: int`

**约束**：
- 新增字段必须有默认值（向后兼容）
- `PaginatedResponse` 使用 Generic TypeVar

### P1（可在 P0 完成后并行实施）

#### §3.B.1 更新 `backend/routers/courses.py` [P1]

**变更方向**：
- `GET /api/courses` 新增参数：`mode`, `department`, `course_category`, `page`, `page_size`
- 新增 `GET /api/courses/filters` — 返回筛选选项（院系列表、课程类别列表），从教务页面动态抓取或硬编码默认列表
- 实现 `POST /api/courses/select` — 真正的选课提交：
  1. 接收 `SelectCourseRequest`（含 course_code, seq_code, token_value, input_code）
  2. 先调用 `POST /student/courseSelect/selectCourse/checkInputCodeAndSubmit` 验证
  3. 验证通过后调用 `POST /student/courseSelect/selectCourses/waitingfor` 提交
  4. 返回 `{success: true/false, message: str}`
- `GET /api/courses` 返回格式改为 `{success, data: {items, total, page, page_size}}`

**约束**：
- 选课提交端点需要先检查登录状态（401）
- tokenValue 和 inputCode 由前端用户输入（父页面 tokenValue 需由前端从 Shadow DOM 获取）
- 后端不做 tokenValue 缓存——每次提交由用户重新输入

#### §3.B.2 更新 `backend/routers/schedule.py` [P1]

**变更方向**：
- 适配新的 `fetch_user_schedule` 调用方式（新 scraper 不再需要逐个查询）
- 返回数据可能包含富文本字段（course_property, course_category, status）——按模型定义返回

**约束**：
- 接口签名不变（向后兼容）
- 仅内部适配新 scraper 的返回值

#### §3.B.3 新增 `backend/routers/proxy.py` 筛选选项端点 [P1]

**变更方向**：
- 新增 `GET /api/proxy/filter-options` — **从教务选课页面动态获取筛选下拉选项（所有编号均为实时解析，严禁硬编码）**
  - 从自由选课页面（freeCourse/index）解析 `<select id="kkxsh">`（82 个院系选项）、`<select id="kclbdm">`（14 个课程类别选项）、`<select id="kclbdm2">`（6 个二级类别选项）
  - 从方案选课页面（planCourse/index）解析额外选项：`<select id="jhxn">`（教学计划年份）、`<select id="xqh">`（校区）、`<select id="kzh">`（课组号）
  - 返回格式 `{departments: [{code, name}], categories: [{code, name}], categories2: [{code, name}], campuses: [{code, name}], ...}`
- 结果缓存 30 分钟（全局键，选项不频繁变更）
- **关键设计决策**：所有编号（院系代码如 888、类别代码如 0/700/701）均从上述 `<select>` 的 `<option value="...">` 实时提取，**绝对不写死在代码中**。当教务系统新增/删除/重命名选项时，前端下拉菜单自动同步

**约束**：
- 如果教务页面解析失败，回退到硬编码的默认选项列表（仅作为紧急兜底，日志需 WARNING 标记）
- 回退到硬编码列表时，前端需显示提示"筛选选项可能不是最新"
- 缓存键为全局（不需要 per-client）
- 解析逻辑必须能处理教务新增 option 的情况（不依赖 option 数量或顺序）

### P2（锦上添花，可在 P0/P1 完成后实施）

#### §3.C.1 更新 `frontend/src/api/client.ts` [P2]

**变更方向**：
- 更新 `CoursesQuery` 接口，新增 `mode`, `department`, `course_category`, `page`, `page_size`
- 更新 `fetchCourses` 函数签名
- 新增 `fetchFilterOptions` 函数
- 新增 `submitSelectCourse` 函数
- 新增 `SelectCourseRequest` 类型
- `fetchSchedule` 不变（向后兼容）

#### §3.C.2 更新 `frontend/src/components/FilterBar.tsx` [P2]

**变更方向**：
- 新增「选课模式」Tab 切换栏（自由选课/方案选课/系任选课/校任选课）
- 新增「开课院系」下拉菜单（从 /api/courses/filters 动态获取选项）
- 新增「课程类别」下拉菜单（同上）
- 保留原有的关键词搜索、校区筛选、冲突排除
- 筛选条件变化时触发父组件回调

**约束**：
- Tab 切换时自动重置分页到第 1 页
- 下拉菜单加载失败时不阻塞其他筛选功能
- 保持与现有 FilterBar 接口的向后兼容

#### §3.C.3 更新 `frontend/src/pages/CoursesPage.tsx` [P2]

**变更方向**：
- 使用新的筛选参数调用 API
- 添加分页控件（上一页/下一页 或 无限滚动）
- 首次加载仅请求第 1 页（page=1, page_size=50）提升首屏速度
- 支持分页导航或"加载更多"
- 集成选课提交按钮（已登录课程可点选课，弹出验证码输入框）

**约束**：
- 模式切换或筛选变更时重置分页
- 选课按钮仅对状态为"可选可退"的课程启用

#### §3.C.4 更新 `frontend/src/components/CourseCard.tsx` [P2]

**变更方向**：
- 新增展示字段：课程类别、选课方式
- 添加"选课"按钮（原为 disabled），点击弹出选课确认对话框（含验证码输入）
- 选课按钮在 course_code 已存在于课表时显示为"已选"且禁用

#### §3.C.5 更新 `frontend/src/hooks/useCourses.ts` [P2]

**变更方向**：
- 更新 hook 签名以支持新的筛选参数
- 添加分页状态管理
- queryKey 包含 mode 和分页参数以触发重新加载

## §4 约束与注意事项

### 不触及的区域
- `backend/proxy/session.py` — 会话管理不变
- `backend/proxy/rewriter.py` — URL 重写不变
- `backend/proxy/forwarder.py` — 请求转发器不变
- `backend/config.py` — 配置项可能新增 URL 常量但结构不变
- `frontend/src/pages/LoginPage.tsx` — 登录页不变
- `frontend/src/pages/SchedulePage.tsx` — 课表页仅适配新数据格式
- `frontend/src/pages/DashboardPage.tsx` — 仪表盘不变

### 向后兼容性
- 所有 API 端点签名变更需向后兼容——新增参数均有默认值
- CourseInfo 和 ScheduleCourse 新增字段必须有默认值（不影响旧前端）
- 旧 scraper 的 `_parse_teaching_time` 函数保留作为兜底

### 已知限制
- 选课模式中的「重修选课」「复修选课」本次不接入——前端 Tab 仅展示 4 种主要模式
- 方案选课和系任选课的 JSON 结构与自由选课不同，需要独立的解析函数
- tokenValue 每次选课提交需要用户手动输入（教务系统的 CSRF 保护机制要求）
- 课程数据全量缓存 5 分钟——高频选课场景下数据可能不是实时最新
- 超过 300 行的文件（`scraper/courses.py` 预计 ~400 行，`routers/courses.py` 预计 ~350 行）需要在实现中通过拆分子模块控制行数：`courses.py` 拆出各模式解析函数到 `courses_parsers.py`（或合并到已有的 `courses.py` 中保持行数 ≤350）

### 依赖变更
- 无新增依赖——BeautifulSoup、httpx、Pydantic 已在 requirements.txt 中

### 性能/并发/安全影响
- **性能**: 全量课程数据 5.5MB JSON，加载耗时约 1-3 秒。通过 5 分钟缓存 + 分页返回，首屏仅传 50 条，响应从秒级降至 <200ms
- **并发**: 课程缓存键为 `{client_id}_{mode}`，不同用户/不同模式独立缓存，无锁争用
- **安全**: 选课提交端点仅接受来自已登录 session 的请求（401 守卫）；tokenValue 由用户手动输入不经过后端存储

## §5 代码量估计

| 文件 | 原始行数 | 变化量 | 最终行数 | 说明 |
|------|---------|--------|---------|------|
| `backend/scraper/schedule.py` | 203 | -60 / +60 | ~200 | 重写 API 端点调用 + 映射逻辑，行数基本持平 |
| `backend/scraper/courses.py` | 468 | -300 / +250 | ~420 | 删除 3 种猜测策略（~250 行），新增多模式端点 + 解析（~250 行），总体 -50 |
| `backend/models/schemas.py` | 66 | +80 | ~146 | 新增 3 个模型 + 已有模型扩展字段 |
| `backend/routers/courses.py` | 127 | +150 | ~280 | 新增筛选、分页、选课提交端点 |
| `backend/routers/schedule.py` | 44 | +10 | ~54 | 适配新 scraper |
| `backend/routers/proxy.py` | 262 | +40 | ~300 | 新增 filter-options 端点 |
| `frontend/src/api/client.ts` | 172 | +40 | ~210 | 新增类型 + 函数 |
| `frontend/src/hooks/useCourses.ts` | 26 | +20 | ~46 | 分页状态管理 |
| `frontend/src/pages/CoursesPage.tsx` | 116 | +80 | ~200 | 分页 + 模式切换 + 选课交互 |
| `frontend/src/components/FilterBar.tsx` | ~80 | +80 | ~160 | 新增 Tab + 两个下拉菜单 |
| `frontend/src/components/CourseCard.tsx` | ~60 | +30 | ~90 | 选课按钮 + 验证码弹窗 |
| **合计** | **~1624** | **+400** | **~2020** | |

**⚠️ 代码量漂移警报**：实际净变更落地时必须落在 ±20%（即 +320 到 +480）范围内。如果偏离 ≥ 30%（即 < +280 或 > +520），触发漂移警报：逐文件核对 §3 列出的变更项是否遗漏实质工作，或是否有范围蔓延。

## §6 关键质量要求

### 性能
- 首屏课程列表响应时间 < 500ms（利用缓存 + 分页 page_size=50）
- 全量数据加载 + 缓存在后台完成，不阻塞首屏请求
- 缓存过期（5 分钟）后第一次请求可能较慢（~2-3s），后续请求 <100ms

### 并发安全
- 课程缓存和课表缓存使用 per-client 键隔离（已在现有 `_cache: Dict[str, Tuple[float, List]]` 基础上）
- 新 scraper 不需要引入额外的锁——asyncio 单线程事件循环中字典操作天然安全

### 安全性
- 选课提交端点必须检查登录状态（401）
- SSRF 防护：选课提交的 URL 硬编码为教务端点，不接受外部 URL
- tokenValue 不持久化存储——每次提交由用户输入
- 密码/凭证不得日志输出

### 错误处理
- 教务 API 5xx → 返回 502 给前端，附带友好错误消息
- 选课提交失败 → 返回教务系统的原始错误消息（如"课余量不足"、"时间冲突"等）
- 筛选选项获取失败 → 回退到硬编码默认列表，不阻塞页面加载
- JSON 解析异常 → 单门课程解析失败不中断整体流程（try-catch + warning log）

## §7 疑问

所有疑问已在方案打磨阶段通过与用户反复确认解决，无遗留模糊点。

## §8 测试流程

### §8.1 测试环境
- **隔离位置**: `/tmp/test-003/`
- **后端依赖**: 运行中的后端服务（localhost:8000），需要有效的教务 session
- **前端依赖**: Vite dev server（localhost:3456 或 5173），需要后端运行
- **外部依赖**: 教务系统可访问（zhjw.scu.edu.cn）
- **特殊工具**: curl + jq 用于 API 测试，浏览器 DevTools 用于前端验证

### §8.2 测试用例

#### 后端测试

| 编号 | 场景 | 前置条件 | 操作步骤 | 预期结果 | 清理 |
|------|------|---------|---------|---------|------|
| T1 | 课表数据获取 | 已登录 session | 1. curl GET /api/schedule | 200，data 包含课程列表，每门课程含 course_code/name/teachers/time_slots | 无 |
| T2 | 课表数据解析验证 | 已登录 session | 1. GET /api/schedule 2. 检查返回的课程字段完整性 | time_slots 有 weekday/start_period/duration；campus/classroom 非空（有数据时） | 无 |
| T3 | 自由选课列表（第1页） | 已登录 session | 1. curl GET "/api/courses?mode=free&page=1&page_size=10" | 200，返回 items（10条）, total（>7000）, page=1, page_size=10 | 无 |
| T4 | 自由选课筛选（课程类别） | 已登录 session | 1. curl GET "/api/courses?mode=free&course_category=国家统一课" | 200，返回的 items 中所有课程的 course_category 为"国家统一课" | 无 |
| T5 | 自由选课筛选（开课院系） | 已登录 session | 1. curl GET "/api/courses?mode=free&department=计算机学院" | 200，返回的 items 中所有课程的 department 包含"计算机" | 无 |
| T6 | 方案选课列表 | 已登录 session | 1. curl GET "/api/courses?mode=plan" | 200，返回方案选课数据 | 无 |
| T7 | 系任选课列表 | 已登录 session | 1. curl GET "/api/courses?mode=depart" | 200，返回系任选课数据 | 无 |
| T8 | 筛选选项获取 | 已登录 session | 1. curl GET /api/courses/filters | 200，返回 departments 和 categories 列表 | 无 |
| T9 | 选课提交（正常流程） | 已登录 session + 有效 tokenValue | 1. curl POST /api/courses/select with valid params | 返回 success 或教务错误消息 | 无 |
| T10 | 选课提交（无 session） | 无 session | 1. curl POST /api/courses/select | 401 "未登录" | 无 |
| T11 | 分页边界测试 | 已登录 session | 1. GET /api/courses?page=99999 | 200，items=[], total=实际总数 | 无 |
| T12 | 关键词搜索 | 已登录 session | 1. GET "/api/courses?keyword=数据结构" | 200，返回的课程名包含"数据结构" | 无 |

#### 前端测试

| 编号 | 场景 | 前置条件 | 操作步骤 | 预期结果 | 清理 |
|------|------|---------|---------|---------|------|
| T13 | 前端构建 | 已安装依赖 | 1. cd frontend && npm run build | TypeScript 无错误，Vite 构建成功 | 无 |
| T14 | 模式 Tab 切换 | 后端运行 + 已登录 | 1. 打开 Courses 页 2. 点击"系任选课" Tab | 数据重新加载，展示系任选课数据 | 无 |
| T15 | 院系筛选下拉 | 后端运行 + 已登录 | 1. 打开 Courses 页 2. 点击院系下拉菜单 | 展开院系列表（数据来自 /api/courses/filters） | 无 |
| T16 | 课程类别筛选 | 后端运行 + 已登录 | 1. 选择"通识模块"类别 2. 确认筛选 | 仅显示该类别的课程 | 无 |
| T17 | 分页导航 | 后端运行 + 已登录 | 1. 在第 1 页 2. 点击"下一页" | 加载第 2 页数据，总数不变 | 无 |
| T18 | 选课按钮交互 | 后端运行 + 已登录 | 1. 点击课程的"选课"按钮 2. 输入验证码 3. 确认 | 弹出验证码输入框；提交后显示成功/失败提示 | 无 |

### §8.3 测试执行顺序
1. T1 → T2（课表数据）
2. T3 → T4 → T5 → T6 → T7 → T8（课程数据 + 筛选）
3. T11 → T12（边界 + 搜索）
4. T9 → T10（选课提交）
5. T13（前端构建）
6. T14 → T15 → T16 → T17 → T18（前端交互）

### §8.4 测试残留检查
- 确认 `/tmp/test-003/` 目录可安全删除
- 确认项目目录 `选课工具/` 下无测试临时文件
- 确认后端无测试产生的缓存文件

### §8.5 进入下一阶段的强制前置条件表

| 阶段 | 完成判定标准 | 不达标处理 |
|------|-------------|-----------|
| 阶段 1: 后端 scraper | T1-T2 通过，T3-T7 通过，T11-T12 通过 | 停下报告，不进入阶段 2 |
| 阶段 2: 后端筛选/选课 | T8-T10 通过 | 停下报告，不进入阶段 3 |
| 阶段 3: 前端构建 | T13 通过（TS 无错误，构建成功） | 停下报告，不进入阶段 4 |
| 阶段 4: 前端交互 | T14-T18 通过 | 停下报告，不进入提交阶段 |
| 提交阶段 | 所有 T1-T18 通过 + 测试残留清理完成 | 补充修复直到全部通过 |

测试通过率未达 100% 前，禁止进入提交阶段。

## §9 提交约束

以下 4 项必须捆绑在同一 git 提交内：
1. (a) 所有代码变更（backend + frontend）
2. (b) 对应文件的摘要更新（`summaries/` 下）
3. (c) `### 被依赖` 反向关系图修复（受影响的依赖方摘要更新）
4. (d) handoff update 的对应段落（`handoff-updates/003-*.md`）

摘要更新不得推迟到「下次再补」。实施评分报告必须在 git 提交前产出，与上述 4 项捆绑。

## §10 实施者打勾 checklist

### P0（阻塞项）

- [ ] §3.A.1.1 在 `schedule.py` 中将 API 端点改为 `GET /student/courseSelect/thisSemesterCurriculum/callback`
- [ ] §3.A.1.2 实现 `dateList[].selectCourseList[]` → ScheduleCourse 的字段映射
- [ ] §3.A.1.3 实现 `timeAndPlaceList[]` → TimeSlot 的映射（classDay→weekday, classSessions→start_period, continuingSession→duration）
- [ ] §3.A.1.4 teacherName 去除末尾 `*` 并 split 为列表
- [ ] §3.A.1.5 campusName + teachingBuildingName + classroomName 合理拼接
- [ ] §3.A.1.6 删除旧 API `courseCurriculum/searchCurriculum/callback` 引用
- [ ] §3.A.1.7 保留 5 分钟 TTL 缓存 + per-client 键
- [ ] §3.A.1.8 保留 `_parse_teaching_time` 作为 timeAndPlaceList 为空时的兜底

- [ ] §3.A.2.1 重写 `fetch_available_courses()`，新签名支持 mode 参数
- [ ] §3.A.2.2 实现自由选课（free）POST 调用 + JSON 解析 + CourseInfo 映射
- [ ] §3.A.2.3 实现方案选课（plan）POST 调用 + JSON 解析 + CourseInfo 映射
- [ ] §3.A.2.4 实现系任选课（depart）POST 调用 + JSON 解析 + CourseInfo 映射
- [ ] §3.A.2.5 实现校任选课（school）POST 调用 + JSON 解析 + CourseInfo 映射
- [ ] §3.A.2.6 POST 请求添加 `Content-Type: application/x-www-form-urlencoded` 和 `X-Requested-With` 头
- [ ] §3.A.2.7 教务原生筛选参数（kclbdm, kkxsh 等）先透传到教务 API
- [ ] §3.A.2.8 keyword/teacher 等非原生参数在教务返回结果上做二次过滤
- [ ] §3.A.2.9 缓存键改为 `{client_id}_{mode}` 隔离不同模式数据
- [ ] §3.A.2.10 删除旧的 `_try_api_list`, `_try_html_parse` 策略函数
- [ ] §3.A.2.11 保留 `_parse_teaching_time` 作为兜底解析
- [ ] §3.A.2.12 单门课程解析失败不中断整体流程（try-catch）

- [ ] §3.A.3.1 CourseInfo 新增 `course_category`, `course_category_code`, `selection_mode`, `restriction` 字段
- [ ] §3.A.3.2 CourseFilter 新增 `mode`, `department`, `course_category`, `page`, `page_size` 字段
- [ ] §3.A.3.3 ScheduleCourse 新增 `course_property`, `course_category`, `status` 字段
- [ ] §3.A.3.4 新增 `SelectCourseRequest` 模型
- [ ] §3.A.3.5 新增 `FilterOptions` 模型
- [ ] §3.A.3.6 新增 `PaginatedResponse[T]` 泛型模型
- [ ] §3.A.3.7 所有新增字段有默认值（向后兼容）

### P1

- [ ] §3.B.1.1 `GET /api/courses` 新增 `mode`, `department`, `course_category`, `page`, `page_size` 参数
- [ ] §3.B.1.2 `GET /api/courses` 返回格式改为 `{success, data: {items, total, page, page_size}}`
- [ ] §3.B.1.3 新增 `GET /api/courses/filters` 端点，返回院系/类别选项
- [ ] §3.B.1.4 实现 `POST /api/courses/select` 端点
- [ ] §3.B.1.5 选课提交先调用 checkInputCodeAndSubmit 验证
- [ ] §3.B.1.6 验证通过后调用 waitingfor 提交
- [ ] §3.B.1.7 选课提交端点 401 守卫
- [ ] §3.B.1.8 后端不做 tokenValue 缓存

- [ ] §3.B.2.1 适配新 `fetch_user_schedule` 调用方式
- [ ] §3.B.2.2 接口签名不变（向后兼容）

- [ ] §3.B.3.1 新增 `GET /api/proxy/filter-options` 端点
- [ ] §3.B.3.2 从 freeCourse/index 解析 `<select>` 选项
- [ ] §3.B.3.3 教务解析失败时回退到硬编码默认列表
- [ ] §3.B.3.4 结果缓存 30 分钟（全局键）

### P2

- [ ] §3.C.1.1 更新 `CoursesQuery` 接口
- [ ] §3.C.1.2 更新 `fetchCourses` 函数签名
- [ ] §3.C.1.3 新增 `fetchFilterOptions` 函数
- [ ] §3.C.1.4 新增 `submitSelectCourse` 函数
- [ ] §3.C.1.5 新增 `SelectCourseRequest` 类型

- [ ] §3.C.2.1 FilterBar 新增选课模式 Tab 切换栏（4 个模式）
- [ ] §3.C.2.2 FilterBar 新增开课院系下拉菜单
- [ ] §3.C.2.3 FilterBar 新增课程类别下拉菜单
- [ ] §3.C.2.4 Tab 切换时重置分页到第 1 页
- [ ] §3.C.2.5 下拉菜单加载失败不阻塞其他功能

- [ ] §3.C.3.1 CoursesPage 使用新筛选参数调用 API
- [ ] §3.C.3.2 添加分页控件（上一页/下一页）
- [ ] §3.C.3.3 首次加载仅请求 page=1, page_size=50
- [ ] §3.C.3.4 模式切换或筛选变更时重置分页
- [ ] §3.C.3.5 集成选课提交按钮

- [ ] §3.C.4.1 CourseCard 展示课程类别、选课方式字段
- [ ] §3.C.4.2 添加"选课"按钮 + 验证码输入弹窗
- [ ] §3.C.4.3 已选课程按钮显示"已选"且禁用

- [ ] §3.C.5.1 useCourses hook 支持新筛选参数
- [ ] §3.C.5.2 添加分页状态管理
- [ ] §3.C.5.3 queryKey 包含 mode 和分页参数

**总计：58 项 checklist 条目**
