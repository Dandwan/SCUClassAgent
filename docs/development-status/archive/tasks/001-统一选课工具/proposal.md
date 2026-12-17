# 任务 001 — 统一选课 Web 工具

## §1 概述

从零构建一个基于浏览器 UI 的四川大学统一选课工具，放在 `选课/选课工具/` 独立目录中。采用 FastAPI（后端）+ React（前端）前后端分离架构：后端作为教务系统反向代理，在登录阶段捕获 Cookie 后调用已知教务 API 爬取课表和可选课程；前端提供登录、课表查看、课程筛选、选课操作界面。

**本任务的核心风险与警告**：
- ⚠️ **反向代理登录可能被教务系统阻拦**：教务系统可能通过 `X-Frame-Options`、CSP、CAPTCHA 阻止嵌入登录。如果反向代理方案失败，需要退回到「新窗口登录 + 手动粘贴 Cookie」方案（见 §4 约束与注意事项）。
- ⚠️ **可选课程列表 API 未知**：现有工具仅通过已知 `courseCode` 反查单门课程，没有发现「列出全部可选课程」的 API 端点。实现时需先探索教务选课页面，定位数据来源（API 或 HTML 解析）。
- ⚠️ **选课提交 API 未知**：现有工具从未实现选课提交，该 API 需从教务前端代码中逆向获取；本次任务仅预留接口。

---

## §2 触发停下报告的红线

实施过程中，遇到以下任一情况必须停下并报告用户，不得硬推：

1. **反向代理登录完全不可行**（教务登录页通过 JavaScript 强制跳转、CAPTCHA 无法绕过、或 iframe 嵌入被严格禁止且无可行替代方案）→ 停下，建议退回方案 B（手动 Cookie 注入）
2. **可选课程数据源无法定位**：尝试了 HTML 解析和 API 逆向两种方式，花费超过 2 小时仍无法获取可选课程列表 → 停下，报告中转用 Excel 导入
3. **任何一个后端端点无法在 2 秒内返回**（不含教务系统自身延迟）→ 停下，排查是否引入不必要的阻塞 I/O
4. **前端构建产物体积 > 500KB gzip** → 停下，检查依赖膨胀
5. **课程数据解析成功率 < 80%**（课程列表中超过 20% 的课程无法正确解析）→ 停下，报告中需要增强解析器鲁棒性
6. **测试环境搭建失败**（无法在 `/tmp/test-001/` 下启动后端并完整执行测试用例）→ 停下修复环境，不进入提交阶段

---

## §3 文件变更指导

> ⚠️ P0 优先级文件必须先完成。P0 未完成前，禁止提交 P1/P2 中的变更。

### P0 — 基础设施（阻塞项，最先完成）

#### §3.A.1 将创建：`选课工具/backend/config.py` — 配置模块
**优先级：P0 | 必须最先完成**

职责：集中管理所有配置项（教务系统 URL、学期 planCode、代理监听地址）。使用 `pydantic-settings` 或简单 dataclass，从环境变量读取，提供默认值。严禁硬编码散布到其他文件中。

关键配置项：
- `JW_BASE_URL`: 教务系统基地址，默认 `http://zhjw.scu.edu.cn`
- `PLAN_CODE`: 学期代码，默认 `2025-2026-2-1`，必须可通过环境变量覆盖
- `HOST/PORT`: 后端监听地址
- `PROXY_TIMEOUT`: 代理请求超时（默认 30s）
- `MAX_REDIRECTS`: 最大重定向跟随次数（默认 10）

#### §3.A.2 将创建：`选课工具/backend/main.py` — FastAPI 应用入口
**优先级：P0 | 必须最先完成**

职责：创建 FastAPI 实例，注册 CORS 中间件（允许前端开发服务器跨域），挂载所有子路由（`proxy`, `schedule`, `courses`），提供 `/api/health` 健康检查端点。配置 session 中间件管理用户会话。

约束：
- CORS 配置必须区分开发/生产环境
- Session 使用 `starlette.middleware.sessions.SessionMiddleware`，密钥随机生成
- 所有路由统一前缀 `/api`

#### §3.A.3 将创建：`选课工具/backend/proxy/session.py` — 教务会话管理
**优先级：P0 | 必须在 proxy 路由之前完成**

职责：管理教务系统的 Cookie 存储和会话关联。核心数据结构：服务端字典 `{session_id: CookieJar}`。提供函数：
- `get_jw_session(session_id: str) -> httpx.AsyncClient` — 获取或创建带 Cookie 的 httpx 客户端
- `save_cookies(session_id, cookies)` — 保存登录后的 Cookie
- `is_logged_in(session_id) -> bool` — 判断是否有有效教务会话

约束：
- Cookie 仅存内存，切勿持久化到磁盘（含敏感认证信息）
- 线程安全：使用 `asyncio.Lock` 保护字典访问
- 会话过期：闲置 30 分钟后自动清理

#### §3.A.4 将创建：`选课工具/backend/proxy/handler.py` — 反向代理处理器
**优先级：P0 | 必须在 proxy 路由之前完成**

职责：实现教务系统 HTML 页面的反向代理逻辑。
- `fetch_and_rewrite(url) -> str`：用 httpx 请求教务页面，用 BeautifulSoup 解析 HTML，将所有 `action`、`src`、`href` 中的绝对 URL 重写为 `/api/proxy/content?url=...` 路径
- `forward_request(method, url, data, headers)`：将表单 POST 转发到教务系统，跟随所有重定向（包括 302/303/307），在每个 30x 响应中捕获 `Set-Cookie`，最终返回重写后的目标页面 HTML
- `detect_login_success(html, url, cookies)`：检测登录是否成功（判定标准：Cookie 中包含教务 session token，或 URL 不再是统一认证域名）

约束：
- 重定向跟随限制 10 次，超出抛出 `TooManyRedirects`
- 必须处理相对 URL（`./path`、`../path`、`/path`）
- 不要改写 `<script>` 中的 URL（过于复杂，复杂性不值得）
- 对统一认证域名（`ua.scu.edu.cn` 等）的页面做完整改写
- 对其他域名资源（CDN CSS/JS）不做改写，保持原始 URL

### P1 — 核心功能（P0 完成后进行）

#### §3.A.5 将创建：`选课工具/backend/models/schemas.py` — Pydantic 数据模型
**优先级：P1**

定义所有 API 响应的数据结构：
- `CourseInfo`：课程号、课序号、课程名、教师（列表）、学分、考试类型、开课院系、上课时间（列表，每项含星期/起始节/连续节）、校区、教室
- `ScheduleCourse`：同上但仅用于课表展示
- `CourseFilter`：筛选参数（关键词、类别、校区、时间冲突检测、课余量阈值）
- `ApiResponse[T]`：通用响应包装（success, data, error）

约束：
- 上课时间必须为结构化数据（weekday: 1-7, start_period: 1-12, duration: 1-4），禁止存原始字符串
- 所有模型使用 Python 原生类型标注，兼容 FastAPI 自动文档生成

#### §3.A.6 将创建：`选课工具/backend/scraper/courses.py` — 可选课程爬取器
**优先级：P1**

职责：使用已登录的教务会话，获取本学期全部可选课程列表。

实现策略（按优先级尝试）：
1. 搜索教务选课页面是否有 `searchCurriculum` 的列表模式（不带 courseCode 参数）或类似的分页 API
2. 若 1 不可行，请求选课页面 HTML，解析课程列表表格
3. 若 2 也不可行，从已知 API 反查（需要课程号列表）

核心函数：
- `fetch_available_courses(client: httpx.AsyncClient) -> list[CourseInfo]`：主入口，返回课程列表
- `parse_course_from_html(html: str) -> list[CourseInfo]`：HTML 解析回退方案

约束：
- 请求间隔 0.5s+，避免触发教务限流
- 解析失败单门课程不中断整体流程，记录警告并跳过
- 结果缓存 5 分钟，避免重复爬取

#### §3.A.7 将创建：`选课工具/backend/scraper/schedule.py` — 已有课表爬取器
**优先级：P1**

职责：获取当前用户的已有课程表（已选课程的上课时间）。

复用已知 API：
- `GET .../courseCurriculum/searchCurriculum/callback?planCode=...&courseCode=...&courseSequenceCode=...`

核心函数：
- `fetch_user_schedule(client: httpx.AsyncClient) -> list[ScheduleCourse]`：主入口

约束：
- 先获取用户已选课程列表（从教务「我的课表」页面或 API），再逐门获取详细上课时间
- 上课时间解析必须复用 `models/schemas.py` 中的结构化格式
- 结果缓存 5 分钟

#### §3.A.8 将创建：`选课工具/backend/routers/proxy.py` — 代理路由
**优先级：P1**

提供反向代理的 HTTP 端点：
- `GET /api/proxy/login` — 触发登录流程，返回重写后的登录页面 HTML
- `POST /api/proxy/submit` — 提交登录表单，跟随重定向，捕获 Cookie
- `GET /api/proxy/content` — 通用代理（`?url=...`），转发对教务资源（CSS/JS/图片）的请求
- `GET /api/proxy/status` — 返回当前用户的登录状态 `{logged_in: bool}`

约束：
- 代理路由的 session ID 从 `request.session` 获取
- `/submit` 端点必须验证请求体为非空
- `/content` 端点必须验证 `url` 参数在教务域名范围内（防止 SSRF）

#### §3.A.9 将创建：`选课工具/backend/routers/schedule.py` — 课表 API 路由
**优先级：P1**

- `GET /api/schedule` — 返回当前用户的课表数据 `list[ScheduleCourse]`
- 调用 `scraper.schedule.fetch_user_schedule()`
- 若未登录（无教务会话），返回 401

#### §3.A.10 将创建：`选课工具/backend/routers/courses.py` — 课程 API 路由
**优先级：P1**

- `GET /api/courses` — 返回可选课程列表 `list[CourseInfo]`，支持 query params 筛选
- `GET /api/courses/{course_code}` — 返回单门课程详情
- `POST /api/courses/{course_code}/select` — 选课操作（**本次仅返回 501 Not Implemented**，预留接口）
- 筛选参数：`keyword`, `category`, `campus`, `teacher`, `hide_conflict`（是否排除与已有课表冲突的课程）

约束：
- 筛选在前端和后端均实现（前端即时筛选，后端做兜底）
- 选课端点留接口即可，不做任何实现

### P2 — 前端（P1 后端可用后进行）

#### §3.A.11 将创建：`选课工具/frontend/` — Vite + React + TypeScript 项目
**优先级：P2**

使用 `npm create vite@latest` 初始化，选择 React + TypeScript 模板。安装依赖：
- `react-router-dom`：路由
- `@tanstack/react-query`：服务端状态管理
- CSS 方案使用 Tailwind CSS（或 CSS Modules，由实施者根据偏好选择）

#### §3.A.12 将创建：`选课工具/frontend/src/api/client.ts` — API 客户端
**优先级：P2**

封装所有后端 API 调用：
- `fetchLoginPage()` → `GET /api/proxy/login`
- `submitLogin(formData)` → `POST /api/proxy/submit`
- `checkLoginStatus()` → `GET /api/proxy/status`
- `fetchSchedule()` → `GET /api/schedule`
- `fetchCourses(filter?)` → `GET /api/courses`
- `selectCourse(courseCode)` → `POST /api/courses/:code/select`

约束：
- 每个函数返回 Promise
- 统一错误处理（401 → 跳转到登录页）
- 请求超时 15s

#### §3.A.13 将创建：`选课工具/frontend/src/hooks/useAuth.ts`
**优先级：P2**

认证状态 Hook：管理登录状态。提供 `{isLoggedIn, login, logout}`。

#### §3.A.14 将创建：`选课工具/frontend/src/hooks/useCourses.ts`
**优先级：P2**

课程数据 Hook：封装 `@tanstack/react-query` 的课程查询和筛选逻辑。

#### §3.A.15 将创建：`选课工具/frontend/src/pages/LoginPage.tsx`
**优先级：P2**

登录页面。使用 iframe 嵌入后端代理的教务登录页面。监听 iframe URL 变化（或后端 `/api/proxy/status` 轮询），检测登录成功。

约束：
- iframe `src` 指向 `/api/proxy/login`
- 提供「登录成功」和「登录失败」的视觉反馈
- 显示加载/等待状态
- 提供「遇到问题？手动获取 Cookie」的兜底链接（可选）

#### §3.A.16 将创建：`选课工具/frontend/src/pages/DashboardPage.tsx`
**优先级：P2**

首页仪表盘。展示：
- 当前课表摘要（本周课程计数、学分总数）
- 可选课程概览（总数、未满课程数）
- 课程表的简化时间网格（7 天 × 12 节）
- 导航入口到课程列表和详细课表

#### §3.A.17 将创建：`选课工具/frontend/src/pages/CoursesPage.tsx`
**优先级：P2**

课程列表页，核心交互页面。包含：
- 筛选栏（关键词搜索、校区、类别、时间冲突排除）
- 课程卡片/列表（每项显示：课程名、教师、时间、地点、课余量、选中概率）
- 每门课右侧「选课」按钮（暂时 disabled，后续实现）
- 加载骨架屏

约束：
- 筛选在客户端即时执行（< 100ms 响应），后端仅提供全量数据
- 列表支持虚拟滚动（若课程超过 200 门）
- 移动端响应式布局

#### §3.A.18 将创建：`选课工具/frontend/src/pages/SchedulePage.tsx`
**优先级：P2**

完整课表页。以清爽列表形式展示已有课程的时间安排。可切换日视图/周视图。

#### §3.A.19 将创建：`选课工具/frontend/src/components/CourseCard.tsx`
**优先级：P2**

课程信息卡片组件，展示单门课程的关键信息。接收 `CourseInfo` 对象，渲染课程名、教师、时间、地点、课余量标签。

#### §3.A.20 将创建：`选课工具/frontend/src/components/FilterBar.tsx`
**优先级：P2**

筛选条件栏组件。包含：文本搜索框、校区下拉、类别下拉、仅显示不冲突开关。变更时触发父组件回调。

#### §3.A.21 将创建：`选课工具/frontend/src/components/Layout.tsx`
**优先级：P2**

页面布局壳组件。包含顶部导航栏（Logo、课表/课程导航链接、登录状态指示器）和主内容区域。

#### §3.A.22 将创建：`选课工具/frontend/src/components/ScheduleGrid.tsx`
**优先级：P2**

课表时间网格组件。7 天 × 12 节网格，已有课程用色块标记。与现有 Excel 中黄色标记逻辑一致。

#### §3.A.23 将创建：`选课工具/frontend/src/App.tsx` 和 `main.tsx`
**优先级：P2**

React 应用入口。配置路由：
- `/login` — LoginPage
- `/` — DashboardPage
- `/courses` — CoursesPage
- `/schedule` — SchedulePage

未登录时所有路由重定向到 `/login`。

### 不创建的文件

无。

### 将删除的文件

无。

---

## §4 约束与注意事项

### 不会触及的区域
- 现有 `选课/` 下的所有 Python 脚本均不修改
- 不修改任何系统级配置

### 向后兼容性
- 新项目，无向后兼容负担

### 已知限制与回退方案
- **反向代理登录**：若教务系统使用 CSP `frame-ancestors 'none'` 或 `X-Frame-Options: DENY`，iframe 嵌入将失败。回退方案：新窗口打开教务登录页，登录后要求用户从浏览器 DevTools 复制 Cookie 字符串粘贴到工具中（类似现有 `t.py` 的手动登录流程，但改为纯浏览器操作）
- **可选课程列表**：若无法找到列表 API，回退方案：前端提供 Excel 导入按钮（复用「预处理/t.py」的格式解析逻辑）
- **选课提交**：本次不实现，预留接口返回 501。后续任务实现时需从教务前端代码逆向 API

### 依赖变更
- 新增依赖：`fastapi`, `uvicorn`, `httpx`, `beautifulsoup4`, `python-multipart`, `pydantic`
- 前端新增：`react`, `react-dom`, `react-router-dom`, `@tanstack/react-query`, `vite`, `typescript`

### 性能约束
- 代理请求超时 30s
- 课程列表缓存 5 分钟
- 前端筛选响应 < 100ms
- API 响应体积：课程列表 < 500KB 未压缩

### 并发安全
- 单用户工具，无并发用户问题
- `asyncio.Lock` 保护 Cookie 字典的并发写入

### 安全约束
- Cookie 仅存内存，禁止持久化
- 代理内容端点必须校验目标 URL 在白名单域名内
- 禁止在日志中打印 Cookie 或认证信息
- POST /api/proxy/submit 必须验证 Content-Type

---

## §5 代码量估计

| 文件 | 类型 | 估计行数 | 说明 |
|------|------|---------|------|
| `backend/config.py` | 创建 | 35 | 纯配置定义 |
| `backend/main.py` | 创建 | 55 | FastAPI 入口 + 中间件挂载 |
| `backend/proxy/__init__.py` | 创建 | 3 | 包声明 |
| `backend/proxy/session.py` | 创建 | 75 | Cookie 管理 + 会话存储 |
| `backend/proxy/handler.py` | 创建 | 180 | 反向代理核心逻辑（URL 重写、表单转发、重定向追踪） |
| `backend/models/__init__.py` | 创建 | 2 | 包声明 |
| `backend/models/schemas.py` | 创建 | 95 | Pydantic 模型定义 |
| `backend/scraper/__init__.py` | 创建 | 2 | 包声明 |
| `backend/scraper/courses.py` | 创建 | 160 | 可选课程爬取 + HTML 解析回退 |
| `backend/scraper/schedule.py` | 创建 | 110 | 课表爬取 + API 调用 |
| `backend/routers/__init__.py` | 创建 | 2 | 包声明 |
| `backend/routers/proxy.py` | 创建 | 70 | 代理路由端点 |
| `backend/routers/schedule.py` | 创建 | 50 | 课表 API 端点 |
| `backend/routers/courses.py` | 创建 | 80 | 课程 API 端点 |
| **后端小计** | | **919** | |
| `frontend/src/api/client.ts` | 创建 | 75 | API 调用封装 |
| `frontend/src/hooks/useAuth.ts` | 创建 | 45 | 认证状态 Hook |
| `frontend/src/hooks/useCourses.ts` | 创建 | 55 | 课程数据 Hook |
| `frontend/src/pages/LoginPage.tsx` | 创建 | 130 | 登录页（含 iframe 通信） |
| `frontend/src/pages/DashboardPage.tsx` | 创建 | 90 | 仪表盘 |
| `frontend/src/pages/CoursesPage.tsx` | 创建 | 140 | 课程列表页 |
| `frontend/src/pages/SchedulePage.tsx` | 创建 | 90 | 课表展示页 |
| `frontend/src/components/CourseCard.tsx` | 创建 | 50 | 课程卡片 |
| `frontend/src/components/FilterBar.tsx` | 创建 | 70 | 筛选栏 |
| `frontend/src/components/Layout.tsx` | 创建 | 45 | 页面布局 |
| `frontend/src/components/ScheduleGrid.tsx` | 创建 | 95 | 课表网格 |
| `frontend/src/App.tsx` | 创建 | 35 | 路由配置 |
| `frontend/src/main.tsx` | 创建 | 10 | 入口 |
| `frontend/vite.config.ts` | 创建 | 20 | Vite 配置 |
| `frontend/package.json` | 创建 | 35 | 依赖声明 |
| **前端小计** | | **985** | |
| `README.md` | 创建 | 60 | 使用说明 |
| **总计** | | **1964** | |

> **代码量漂移警报**：实施完成时实际代码量必须落在估算的 ±20% 范围内（1571～2357 行）。若偏离 ≥ 30%，必须逐文件核对未做的指导项并停下报告。所有后端文件均未超过 300 行阈值；`proxy/handler.py`（180 行估计）接近上限，若实现中超 300 行需拆分为 `rewriter.py`（URL 重写）和 `forwarder.py`（请求转发）。

---

## §6 关键质量要求

### 性能
- 后端所有 I/O 操作（代理请求、教务 API 调用）使用 `httpx.AsyncClient` 异步执行，不得使用同步阻塞库（如 `requests`）
- 课程列表数据在前端使用 `useMemo` 缓存筛选计算结果
- 代理页面 HTML 解析使用 `lxml` 解析器（比 `html.parser` 快 3-5x）

### 并发安全
- Session/Cookie 字典使用 `asyncio.Lock` 保护
- 单用户场景下无严重并发问题，但代码结构需支持将来多用户扩展

### 安全性
- 代理端点 `/api/proxy/content` 必须验证 `url` 参数白名单（仅允许 `zhjw.scu.edu.cn` 和统一认证域名）
- Cookie 禁止写入日志
- 后端不存储用户密码

### 错误处理
- 教务系统不可达 → 返回 502，前端展示「教务系统暂时无法访问」
- 爬取解析失败 → 跳过单条记录，记录警告，返回部分结果
- 代理超时 → 返回 504，前端展示重试按钮

---

## §7 疑问

所有疑问已在方案打磨阶段通过与用户反复确认解决，无遗留模糊点。
- 技术栈：FastAPI + React，前后端分离
- 登录方案：反向代理（若有障碍退回到手动 Cookie）
- 评分功能：暂不实现
- 选课提交：预留接口（返回 501）
- 课程展示：简洁列表/卡片形式
- 数据来源：爬取教务页面

---

## §8 测试流程

### §8.1 测试环境

- **隔离目录**：`/tmp/test-001/`（完全独立于项目目录）
- **后端启动**：`cd 选课工具/backend && python -m uvicorn main:app --port 8765`
- **前端启动**：`cd 选课工具/frontend && npm run dev -- --port 3456`
- **测试数据**：使用预先保存的教务系统 HTML 页面和 API JSON 响应的 fixture 文件（放在 `/tmp/test-001/fixtures/`），不依赖真实教务系统
- **清理验证**：测试完成后检查 `选课工具/` 目录下无测试残留（`__pycache__` 除外，该项目应在 `.gitignore` 中）

### §8.2 测试用例

#### 阶段 1：后端基础设施（T1-T3）

**T1 — 健康检查**
- 场景：后端正常启动
- 前置条件：后端在 8765 端口运行
- 操作：`curl http://localhost:8765/api/health`
- 预期：返回 200，`{"status": "ok"}`
- 清理：无

**T2 — 代理登录页面获取**
- 场景：请求教务登录页代理
- 前置条件：使用 `/tmp/test-001/fixtures/login_page.html` 模拟教务响应（通过 monkeypatch `httpx.AsyncClient.get`）
- 操作：启动后端 + monkeypatch → `curl http://localhost:8765/api/proxy/login`
- 预期：返回重写后的 HTML，表单 `action` 指向 `/api/proxy/submit`，教务绝对 URL 被替换为 `/api/proxy/content?url=...`
- 清理：移除 monkeypatch，重启后端

**T3 — 登录表单提交与 Cookie 捕获**
- 场景：模拟登录提交流程
- 前置条件：fixture 提供统一认证响应（302 + Set-Cookie）和最终重定向页面
- 操作：`curl -X POST http://localhost:8765/api/proxy/submit -d "username=test&password=test"`
- 预期：后端跟随所有重定向，捕获 Set-Cookie，最终返回 200 + 重写后的选课主页 HTML；`/api/proxy/status` 返回 `{"logged_in": true}`
- 清理：重置后端 session 状态

#### 阶段 2：数据爬取（T4-T6）

**T4 — 课表数据获取**
- 场景：获取已登录用户的课程表
- 前置条件：session 已标记为登录；fixture 提供 `searchCurriculum/callback` JSON 响应
- 操作：`curl http://localhost:8765/api/schedule`
- 预期：返回 200，body 为 `list[ScheduleCourse]`，每门课含课程名、教师、上课时间（结构化）等字段
- 清理：无

**T5 — 可选课程列表获取（API 路径）**
- 场景：获取可选课程列表
- 前置条件：Session 已登录；fixture 提供课程列表 API JSON
- 操作：`curl http://localhost:8765/api/courses`
- 预期：返回 200，body 为 `list[CourseInfo]`，含课程号、课程名、课余量、教师等信息
- 清理：无

**T6 — 未登录访问拒绝**
- 场景：未登录时访问受保护端点
- 前置条件：Session 未登录
- 操作：`curl http://localhost:8765/api/schedule` 和 `curl http://localhost:8765/api/courses`
- 预期：均返回 401，`{"success": false, "error": "未登录"}`
- 清理：无

#### 阶段 3：前端功能（T7-T11）

**T7 — 前端构建成功**
- 场景：前端项目可正常构建
- 前置条件：`npm install` 完成
- 操作：`npm run build`
- 预期：无错误退出，产出 `dist/` 目录，总大小 < 500KB gzip
- 清理：`rm -rf dist/`

**T8 — 登录页面渲染**
- 场景：LoginPage 渲染并嵌入 iframe
- 前置条件：后端运行，`/api/proxy/login` 返回重写后的 HTML
- 操作：浏览器访问 `http://localhost:3456/login`
- 预期：页面显示 iframe，iframe 内加载代理登录页；轮询 `/api/proxy/status` 显示登录状态
- 清理：无

**T9 — 课程列表页筛选**
- 场景：CoursesPage 渲染课程列表并支持筛选
- 前置条件：后端 `/api/courses` 返回 fixture 数据（至少 10 门课程）
- 操作：页面加载 → 确认列表显示 → 输入关键词筛选 → 切换校区筛选 → 勾选「隐藏冲突」
- 预期：筛选即时响应（视觉延迟 < 100ms），结果数量变化正确
- 清理：无

**T10 — 课表页展示**
- 场景：SchedulePage 渲染课表
- 前置条件：后端 `/api/schedule` 返回 fixture 数据
- 操作：页面加载 → 确认课程列表显示 → 切换日视图/周视图
- 预期：课程按时间排列，时间、地点、教师信息完整
- 清理：无

**T11 — 选课按钮状态**
- 场景：选课按钮显示为禁用状态
- 前置条件：CoursesPage 已加载课程列表
- 操作：点击任意课程的「选课」按钮
- 预期：按钮 disabled（灰色），hover 显示 tooltip「功能开发中」；或点击后弹出提示「选课功能即将上线」
- 清理：无

#### 阶段 4：错误处理（T12-T14）

**T12 — 教务不可达**
- 场景：后端代理连接教务系统超时
- 前置条件：monkeypatch 后端代理函数模拟超时
- 操作：`curl http://localhost:8765/api/proxy/login`
- 预期：返回 502，`{"success": false, "error": "教务系统暂时无法访问"}`
- 清理：移除 monkeypatch

**T13 — 爬取部分失败**
- 场景：课程列表中单门课程解析失败
- 前置条件：fixture 混入一条格式异常的课程数据
- 操作：`curl http://localhost:8765/api/courses`
- 预期：返回 200，跳过异常课程，日志中有 WARNING 记录，其余课程正常返回
- 清理：无

**T14 — 代理 SSRF 防护**
- 场景：尝试通过代理访问外部恶意 URL
- 前置条件：后端运行
- 操作：`curl "http://localhost:8765/api/proxy/content?url=http://evil.com/phish"`
- 预期：返回 400，`{"success": false, "error": "不允许的目标域名"}`
- 清理：无

### §8.3 测试执行顺序

执行顺序：**T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11 → T12 → T13 → T14**

按阶段分组，每个阶段完成后暂停验证，确认无残留再进下一阶段。

### §8.4 测试残留检查

全部测试完成后，在项目目录执行：
```bash
find 选课工具/ -name '*.pyc' -o -name 'test_*' -o -name '*.test.*' -o -name '__pycache__' | grep -v node_modules
```
确保除 `__pycache__` 外无测试文件残留在项目目录中。

---

### §8.5 进入下一阶段的强制前置条件表

| 阶段 | 完成判定 | 不达标处理 |
|------|---------|-----------|
| 阶段 1 | T1-T3 全部通过，后端代理登录流程可跑通 | 停下报告，不进入阶段 2 |
| 阶段 2 | T4-T6 全部通过，课表和课程数据可正常获取 | 停下报告，不进入阶段 3 |
| 阶段 3 | T7-T11 全部通过，前端所有页面可渲染和交互 | 停下报告，不进入阶段 4 |
| 阶段 4 | T12-T14 全部通过，错误处理验证完成 | 记录为已知限制（若部分用例因环境限制无法执行），继续 |
| 提交阶段 | 所有 14 个用例通过 + 项目目录无测试残留 | 不达标则禁止提交，修复后重新执行全部测试 |

---

## §9 提交约束

本次任务产出的所有内容（代码、摘要、交接更新）必须在同一个 git 提交中，包含以下 4 项：

1. **代码变更**：`选课/选课工具/` 下所有新建文件
2. **摘要更新**：每个创建的文件对应的 `summaries/` 摘要（遵循镜像目录结构）
3. **反向关系图修复**：摘要中 `### 被依赖` 关系的双向维护
4. **交接更新**：`handoff-updates/001-统一选课工具实现.md`

摘要更新不得推迟到「下次再补」。实施评分报告必须在 git 提交前产出。

---

## §11 版本控制注记

> ⚠️ 当前项目未初始化 Git 仓库。`§9 提交约束` 中的捆绑提交要求在 Git 可用前暂无法执行。建议在实施开始前执行 `git init` 初始化仓库。若始终无 Git，则 §9 退化为手动检查清单：代码变更、摘要更新、交接更新三项均已完成即可。

---

## §10 实施者打勾 checklist

> 实施者逐项打勾，以下为预期 85 项。每项格式：`- [ ] §X.Y 描述`

### P0 — 基础设施

- [ ] §3.A.1 创建 `backend/config.py`，定义所有配置项（BASE_URL, PLAN_CODE, HOST, PORT, PROXY_TIMEOUT, MAX_REDIRECTS）
- [ ] §3.A.1 `config.py` 配置项从环境变量读取，提供默认值
- [ ] §3.A.1 配置项使用 pydantic-settings 或 dataclass
- [ ] §3.A.2 创建 `backend/main.py`，初始化 FastAPI 实例
- [ ] §3.A.2 配置 CORS 中间件（区分开发/生产）
- [ ] §3.A.2 挂载 session 中间件（starlette SessionMiddleware）
- [ ] §3.A.2 注册所有子路由（proxy, schedule, courses）
- [ ] §3.A.2 提供 `/api/health` 端点
- [ ] §3.A.3 创建 `backend/proxy/__init__.py`
- [ ] §3.A.3 创建 `backend/proxy/session.py`，实现 Cookie 字典存储
- [ ] §3.A.3 实现 `get_jw_session()` 函数
- [ ] §3.A.3 实现 `save_cookies()` 函数
- [ ] §3.A.3 实现 `is_logged_in()` 函数
- [ ] §3.A.3 Cookie 仅存内存，30 分钟过期自动清理
- [ ] §3.A.3 使用 asyncio.Lock 保护字典并发访问
- [ ] §3.A.4 创建 `backend/proxy/handler.py`
- [ ] §3.A.4 实现 `fetch_and_rewrite()`：获取教务页面 + HTML URL 重写
- [ ] §3.A.4 实现表单 `action` 属性重写
- [ ] §3.A.4 实现 `src`/`href` 属性重写（绝对 URL → 代理路径）
- [ ] §3.A.4 实现 `forward_request()`：表单 POST 转发
- [ ] §3.A.4 实现重定向跟随（最多 10 次）
- [ ] §3.A.4 在重定向中捕获 Set-Cookie
- [ ] §3.A.4 实现 `detect_login_success()`：检测登录完成
- [ ] §3.A.4 处理相对 URL（`./path`, `../path`, `/path`）
- [ ] §3.A.4 不改写 `<script>` 标签内 URL
- [ ] §3.A.4 统一认证域名页面做完整改写，CDN 资源不改写

### P1 — 核心功能（后端）

- [ ] §3.A.5 创建 `backend/models/__init__.py` 和 `schemas.py`
- [ ] §3.A.5 定义 `CourseInfo` Pydantic 模型（含上课时间结构化字段）
- [ ] §3.A.5 定义 `ScheduleCourse` Pydantic 模型
- [ ] §3.A.5 定义 `CourseFilter` Pydantic 模型
- [ ] §3.A.5 定义 `ApiResponse[T]` 通用响应模型
- [ ] §3.A.5 上课时间使用结构化字段（weekday, start_period, duration），禁止存原始字符串
- [ ] §3.A.6 创建 `backend/scraper/courses.py`
- [ ] §3.A.6 实现 `fetch_available_courses()`：主入口
- [ ] §3.A.6 优先尝试 API 列表模式，再回退 HTML 解析
- [ ] §3.A.6 实现 `parse_course_from_html()`：HTML 解析回退
- [ ] §3.A.6 请求间隔 ≥ 0.5s，避免教务限流
- [ ] §3.A.6 单门课程解析失败不中断整体，记录 WARNING 并跳过
- [ ] §3.A.6 结果缓存 5 分钟
- [ ] §3.A.7 创建 `backend/scraper/schedule.py`
- [ ] §3.A.7 实现 `fetch_user_schedule()`：获取已有课表
- [ ] §3.A.7 先获取已选课程列表，再逐门获取详细上课时间
- [ ] §3.A.7 上课时间解析复用 `models/schemas.py` 结构化格式
- [ ] §3.A.7 结果缓存 5 分钟
- [ ] §3.A.8 创建 `backend/routers/proxy.py`
- [ ] §3.A.8 实现 `GET /api/proxy/login` 端点
- [ ] §3.A.8 实现 `POST /api/proxy/submit` 端点
- [ ] §3.A.8 实现 `GET /api/proxy/content` 端点（含 URL 白名单校验，防 SSRF）
- [ ] §3.A.8 实现 `GET /api/proxy/status` 端点
- [ ] §3.A.9 创建 `backend/routers/schedule.py`
- [ ] §3.A.9 实现 `GET /api/schedule` 端点（未登录返回 401）
- [ ] §3.A.10 创建 `backend/routers/courses.py`
- [ ] §3.A.10 实现 `GET /api/courses` 端点（支持筛选 query params）
- [ ] §3.A.10 实现 `GET /api/courses/{course_code}` 端点
- [ ] §3.A.10 实现 `POST /api/courses/{course_code}/select` 端点（返回 501）

### P2 — 前端

- [ ] §3.A.11 初始化 `frontend/` 项目（Vite + React + TypeScript）
- [ ] §3.A.11 安装依赖：react-router-dom, @tanstack/react-query, Tailwind CSS
- [ ] §3.A.11 配置 vite.config.ts（代理到后端 8765）
- [ ] §3.A.12 创建 `frontend/src/api/client.ts`
- [ ] §3.A.12 封装 `fetchLoginPage()`, `submitLogin()`, `checkLoginStatus()`
- [ ] §3.A.12 封装 `fetchSchedule()`, `fetchCourses()`, `selectCourse()`
- [ ] §3.A.12 统一错误处理（401 → 跳转登录页）
- [ ] §3.A.12 请求超时 15s
- [ ] §3.A.13 创建 `frontend/src/hooks/useAuth.ts`
- [ ] §3.A.14 创建 `frontend/src/hooks/useCourses.ts`
- [ ] §3.A.15 创建 `frontend/src/pages/LoginPage.tsx`
- [ ] §3.A.15 LoginPage 使用 iframe 嵌入 `/api/proxy/login`
- [ ] §3.A.15 轮询 `/api/proxy/status` 检测登录状态
- [ ] §3.A.15 提供登录成功/失败/加载的视觉反馈
- [ ] §3.A.16 创建 `frontend/src/pages/DashboardPage.tsx`
- [ ] §3.A.16 展示课表摘要、课程概览、导航入口
- [ ] §3.A.17 创建 `frontend/src/pages/CoursesPage.tsx`
- [ ] §3.A.17 集成 FilterBar + CourseCard 列表
- [ ] §3.A.17 筛选在客户端即时执行（< 100ms）
- [ ] §3.A.17 课程 > 200 门时使用虚拟滚动
- [ ] §3.A.17 选课按钮 disabled + tooltip
- [ ] §3.A.18 创建 `frontend/src/pages/SchedulePage.tsx`
- [ ] §3.A.18 支持日/周视图切换
- [ ] §3.A.19 创建 `frontend/src/components/CourseCard.tsx`
- [ ] §3.A.19 展示课程名、教师、时间、地点、课余量标签
- [ ] §3.A.20 创建 `frontend/src/components/FilterBar.tsx`
- [ ] §3.A.20 含关键词搜索、校区、类别、不冲突开关
- [ ] §3.A.21 创建 `frontend/src/components/Layout.tsx`
- [ ] §3.A.21 含导航栏和登录状态指示
- [ ] §3.A.22 创建 `frontend/src/components/ScheduleGrid.tsx`
- [ ] §3.A.22 7 天 × 12 节网格，已有课用色块标记
- [ ] §3.A.23 创建 `App.tsx` 配置路由（/, /login, /courses, /schedule）
- [ ] §3.A.23 未登录重定向到 /login
- [ ] §3.A.23 创建 `main.tsx` 入口文件
- [ ] 创建 `README.md`（含安装、启动、使用说明）
- [ ] 创建 `backend/requirements.txt`（含所有 Python 依赖）
- [ ] 整体验证：前端 dev server + 后端同时运行，手动流程走通 