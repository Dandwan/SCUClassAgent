# 开发任务：将登录页从 iframe 嵌入改为直接加载原始页面

**编号**：002
**日期**：2026-06-25

## 1. 概述

将当前登录页通过 iframe 嵌入后端反向代理教务登录页的方案，替换为**直接加载并内联渲染教务登录页的原始 HTML**。后端新增纯 API 端点将重写后的 HTML 包裹在 JSON 中返回（`{"html": "..."}`）；前端 fetch 该端点，提取 HTML 后用 `dangerouslySetInnerHTML` 直接渲染在页面中，并通过事件委托拦截表单提交以阻止页面跳转、改为走 AJAX 通道完成登录。后端始终返回 JSON，符合前后端分离架构。

**动机**：iframe 方案强依赖教务系统不设 `X-Frame-Options: DENY`——实际情况可能被阻止。内联渲染消除了对 iframe 的依赖，登录页成为应用原生的一部分（同一 DOM、同一样式上下文）。同时保留原始页面结构，无需猜测教务表单的字段名和验证码机制。

**预期效果**：用户访问 `/login` 时看到的是直接嵌入页面的教务登录表单（外观与教务原站一致，CSS/JS 通过代理加载），输入凭据提交后由前端拦截、走 `/api/proxy/submit` 通道认证，登录成功后自动跳转。

### 1.1 本任务的核心风险与警告

> ⚠️ 以下风险可能导致大块重做——与 §4 中温和的「已知限制」不同，本节列出的是可能导致实施失败或被退回重做的**严重风险**。实施前必读。

| 风险 | 严重度 | 缓解 / 前置条件 |
|------|--------|----------------|
| `dangerouslySetInnerHTML` 不执行 `<script>` 标签，若教务登录页依赖 JS 进行表单校验或 CSRF token 动态生成，登录将失败 | 🔴 阻断性 | 先测试：手动在浏览器中禁用 JS 后访问教务登录页，确认纯 HTML 表单能否正常提交。若必须 JS，则声明为不可行并停下 |
| 内联渲染的 HTML 中 `<link>` 和 `<style>` 可能导致样式泄漏/冲突，影响应用其他部分 | 🟡 重大 | 使用 Shadow DOM 或 `<iframe>` 沙箱的 `srcdoc` 属性隔离样式；优先用 Shadow DOM |
| 教务登录表单的 `action` 被重写为 `/api/proxy/submit`，但内联表单直接 POST 会导致浏览器导航到后端返回的页面（失去 SPA 上下文） | 🔴 阻断性 | 通过事件委托 `e.preventDefault()` 拦截表单提交，改用 `fetch` 走 AJAX 通道提交并轮询 |
| 教务页面可能触发 302 重定向链，内联 HTML 中的相对路径资源加载可能失败 | 🟡 重大 | 后端的 `rewrite_url()` 已将相对路径转为绝对代理路径，资源加载理论上不会失败 |

## 2. 触发停下报告的红线

### 2.1 硬性停下条件

以下任一条件触发时，立即停止并报告：

1. 教务登录页在禁用 JavaScript 的浏览器环境中无法正常提交登录（测试方法：curl 模拟表单 POST，检查是否返回 200 + 包含选课关键词）
2. 内联渲染后，教务表单的样式严重破坏应用布局（如覆盖导航栏、撑破容器），且 Shadow DOM 隔离方案无法解决
3. 表单提交拦截后，Cookie 捕获成功率低于 50%（与 iframe 方案对比测试 10 次）
4. 教务页面包含 `<meta>` 重定向或 JS 重定向逻辑，导致内联渲染后页面自动跳转离开

### 2.2 允许声明遗留的条件

- 教务页面的交互式 JS 功能（如验证码刷新按钮、密码可见性切换）不可用——接受，核心登录功能走服务端表单提交
- 非关键 CSS 动画或过渡效果丢失——接受
- 登录页内嵌的第三方脚本（如统计代码）无法执行——接受

### 2.3 严禁 placeholder

**本任务严令禁止 placeholder 实现。** 以下行为视为违规：

- 在内联渲染区域写 "<!-- 验证码刷新功能待实现 -->" 注释代替实际功能
- 表单拦截逻辑仅 `e.preventDefault()` 但不做后续 AJAX 提交
- 测试用例用 `expect(true).toBe(true)` 代替实际验证

## 3. 文件变更指导

> **实施顺序**：严格按 P0 → P1 → P2 顺序执行。**P0 项未完成并验证前，禁止提交 P1/P2 项中可能破坏 P0 验证能力的变更。**
>
> - **P0（阻塞项）**：后端 proxy_submit 支持 JSON 响应 + 前端 HTML 加载与内联渲染。P0 完成后即可看到登录表单。
> - **P1（核心项）**：前端表单提交拦截 + 轮询登录状态。P1 完成后端到端登录流程可走通。
> - **P2（改善项）**：样式隔离、useAuth Hook 微调、兜底保留。

### 3.1 将修改的文件

#### `backend/routers/proxy.py` `[P0]`

**变更方向**：

1. **新增 `GET /api/proxy/login-html` 端点**：与现有的 `proxy_login` 逻辑相同（获取教务登录页、跟随 redirect 直到稳定、重写 HTML 中的 URL），但**不直接返回 HTML**——而是将重写后的 HTML 字符串包裹在 JSON 响应中返回：`{"html": "<!DOCTYPE html>...<form>...</form>..."}`。这样后端始终是纯 API（只返回 JSON），前端从 JSON 中提取 HTML 字符串再渲染。

2. **修改 `POST /api/proxy/submit` 端点**：改为**始终返回 JSON**（不再返回 HTML）。登录提交完成后返回 `{"success": true}` 或 `{"success": false, "error": "..."}`。移除现有的 HTML 返回路径——iframe 方案已被替代，无需保留旧的 HTML 响应行为。

3. **`proxy_login`（GET /api/proxy/login）端点不做修改**——保留作为兜底方案（用户可在新窗口手动打开）。

4. **不改动** `LoginSubmitData` 模型。

**关键约束**：

- `login-html` 端点复用 `fetch_and_rewrite` 获取并重写 HTML，仅改变返回格式（JSON 包裹）
- `login-html` 仍然捕获初始 Cookie
- `proxy_submit` 不再检查 `Accept` 头，统一返回 JSON
- 不要修改 `proxy_content` 通用代理端点

#### `frontend/src/pages/LoginPage.tsx` `[P0/P1]`

**变更方向**：

**完全重写此组件**，从 iframe + 轮询模式改为**内联 HTML 渲染 + 表单拦截**模式：

##### P0 — HTML 加载与内联渲染

1. **初始化阶段**：组件挂载时，调用 `fetch('/api/proxy/login-html')` 获取 JSON 响应（`{"html": "..."}`），从中提取 `html` 字段。加载中显示 spinner。获取成功后存入 state。获取失败时显示错误提示。

2. **内联渲染**：将提取到的 HTML 字符串通过 `dangerouslySetInnerHTML` 渲染在一个容器 `<div>` 中。使用 Shadow DOM（`element.attachShadow({mode: 'open'})` + `shadowRoot.innerHTML = html`）隔离教务页面的样式，防止污染应用全局样式。

3. **状态显示**：保留 `loading` → `ready` → `waiting` → `success` → `timeout` 状态机。`ready` 表示 HTML 已加载并渲染完成。

##### P1 — 表单提交拦截与轮询

4. **表单拦截**：在包含内联 HTML 的容器上使用 `useEffect` 注册 `submit` 事件监听器（事件委托，捕获阶段）：
   - `e.preventDefault()` 阻止浏览器原生表单提交
   - 从 `e.target` 提取 `FormData`
   - 将 `FormData` 序列化为 JSON（字段名来自教务原始表单，无需前端硬编码）
   - 调用 `submitLogin()` 发送到 `/api/proxy/submit`（带 `Accept: application/json`）
   - 提交成功后启动轮询

5. **轮询检测**：复用现有轮询逻辑（`POLL_INTERVAL=2000`、`MAX_POLLS=30`）。触发时机从 iframe onLoad 改为 AJAX 提交响应成功后。

6. **删除内容**：
   - 移除 `<iframe>` 元素及相关的 `iframeRef`、`iframeHeight` 状态
   - 移除 `postMessage` 事件监听（用于自适应高度）
   - 移除 `fetchLoginPage()` 调用
   - 移除 `setStatus('waiting')` 的自动触发（`useEffect` 中的 `startPolling()`）

7. **兜底保留**：保留「遇到问题？」折叠区，内容更新为：
   - 链接到 `/api/proxy/login`（新窗口打开原始登录页）
   - 「手动检测登录状态」按钮

**关键约束**：

- Shadow DOM 容器需要先创建 host 元素，再用 `useRef` 获取 DOM 引用后调用 `attachShadow()`
- 表单拦截的事件监听器必须在组件卸载时清理（`useEffect` 返回清理函数）
- 提交按钮显示 loading 状态：提交期间禁用按钮
- 禁止在 state 中存储密码——提交后立即清除 FormData 引用
- 保持样式风格与现有组件一致（外层容器使用内联样式对象）

#### `frontend/src/api/client.ts` `[P1]`

**变更方向**：

1. **修改 `submitLogin()` 函数签名**：从 `(username: string, password: string)` 改为接受一个 `Record<string, string>` 字段对象，使其可透传来自教务原始表单的任意字段集合。后端 `proxy_submit` 已统一返回 JSON，无需额外 `Accept` 头。

2. **无需新增** `fetchLoginInfo()` 函数——前端直接用 `fetch('/api/proxy/login')` 获取 HTML。

**关键约束**：

- 保持现有 `checkLoginStatus()`、`fetchLoginPage()` 等函数签名不变
- `submitLogin()` 的内部实现从手动构造 `{username, password}` 改为透传整个字段对象
- 向后兼容：`submitLogin(username, password)` 的旧签名保留为 convenience wrapper，内部转为字段对象

#### `frontend/src/hooks/useAuth.ts` `[P2]`

**变更方向**：

`login()` 函数签名更新：从 `(username: string, password: string)` 改为 `(formData: Record<string, string>)`，直接透传给 `submitLogin()`。其余逻辑（状态检查、错误处理、loading 管理）不变。

**关键约束**：

- 保持 `useAuth` 的其他公共接口不变（`isLoggedIn`、`logout`、`checking` 等字段照旧）

### 3.2 将创建的文件

无新文件创建。所有变更均在现有文件内完成。

### 3.3 将删除的文件

无文件删除。

## 4. 约束与注意事项

> **注**：严重风险性内容已移至 §1.1「核心风险与警告」。本节仅包含边界定义、兼容性约束和温和的已知限制。

### 不会触及的文件/区域

- `backend/proxy/rewriter.py` — URL 重写逻辑完全不动
- `backend/proxy/forwarder.py` — 请求转发和登录检测逻辑不动
- `backend/proxy/session.py` — 会话管理不动
- `backend/scraper/` — 课程和课表爬取器不动
- `backend/routers/schedule.py`、`backend/routers/courses.py` — 课表和课程路由不动
- `frontend/src/pages/DashboardPage.tsx`、`CoursesPage.tsx`、`SchedulePage.tsx` — 其余页面不动
- `frontend/src/components/` — 所有组件不动
- `frontend/src/App.tsx` — 路由配置不动

**特别标注**：`backend/routers/proxy.py` 中的 `proxy_login`（GET /api/proxy/login）端点**保留不动**——前端内联 HTML 正是调用它的输出。

### 向后兼容性

- `proxy_submit`：新增 `Accept: application/json` 路径，不传 JSON Accept 时行为与旧版完全一致
- `submitLogin()`：旧签名 `(username, password)` 作为 convenience wrapper 保留
- `useAuth().login()`：签名变更，但仅 LoginPage 调用它
- iframe 兜底方案：`/api/proxy/login` 端点保留，用户可通过折叠区的新窗口链接打开

### 已知限制

- 教务页面中的 JavaScript 不会执行（React 的 `dangerouslySetInnerHTML` 的限制）——这意味着验证码刷新、密码可见性切换等 JS 功能不可用。如果教务登录必需 JS，则此方案不适用
- Shadow DOM 内的 `<link>` 标签在部分浏览器中可能不加载外部样式表——需要实际测试确认
- 登录页内的 CSP 策略（如 `Content-Security-Policy` header）可能阻止内联样式或脚本

### 性能影响

- 首次加载登录页时多一次 HTML fetch 请求（~几十 KB），延迟约 1-3 秒
- 移除 iframe 减少一次浏览器子页面渲染和 postMessage 通信开销
- 其余端点性能无变化

### 并发安全影响

无。前端表单提交和轮询是单用户操作，不存在并发。

### 安全影响

- 密码通过 HTTPS POST 发送（生产环境）
- Cookie 仅在后端存储，前端不可访问（`httpOnly`）
- Shadow DOM 提供样式隔离，防止教务页面注入 CSS 影响应用
- `dangerouslySetInnerHTML` 渲染的 HTML 来自后端 trust proxy（已过滤非同源资源），XSS 风险可控

### 依赖变更

无新增依赖。

## 5. 代码量估计

| 文件 | 原始行数 | 预计变化 | 预计最终行数 |
|------|---------|---------|------------|
| `backend/routers/proxy.py` `[P0]` | 185 | +25 | 210 |
| `frontend/src/api/client.ts` `[P1]` | 154 | +20 | 174 |
| `frontend/src/pages/LoginPage.tsx` `[P0/P1]` | 186 | +30 | 216 |
| `frontend/src/hooks/useAuth.ts` `[P2]` | 61 | +5 | 66 |
| **合计** | **586** | **+80** | **666** |

所有文件预计最终行数均在 300 行以下，无需拆分方案。

### 5.1 代码量漂移警报

> ⚠️ 代码量不仅用于规划——它是**反向探测实现漂移的警报工具**。

- **正常范围**：实际净变更落在估算的 ±20% 内（即 +64 ~ +96 行）。
- **警报阈值**：实际净变更偏离估算 ≥ **30%**（< +49 行或 > +91 行），必须触发漂移检查
- **特别警惕**：代码量**远小于**估算（如仅 +20 行）通常意味着 placeholder 化或跳过了实质内容

## 6. 关键质量要求

- **性能**：Shadow DOM 初始化在 `useEffect` 中执行一次；HTML 内容通过 state 管理避免重复渲染；表单拦截用事件委托而非给每个元素绑监听器
- **安全性**：Shadow DOM `mode: 'open'` 允许应用访问内部 DOM（用于事件委托），但不暴露给外部；密码字段不在 state 中存储；`dangerouslySetInnerHTML` 内容仅来自后端
- **错误处理**：HTML 获取失败时显示明确错误提示 + 重试按钮；表单提交失败时显示错误消息且不启动轮询；轮询超时后提供手动检测入口
- **提交约束**：不得在 HTML 获取成功后自动开始轮询——必须等用户提交表单后才开始

## 7. 疑问

所有疑问已在方案打磨阶段通过与用户反复确认解决，无遗留模糊点。

## 8. 测试流程

### 8.1 测试环境

- **测试位置**：`/tmp/test-002/`
- **环境要求**：Python 3.10+、Node.js 18+、后端依 requirements.txt、前端 `npm install` 完成
- **测试工具**：curl（后端 API）、浏览器（前端手动验证）、`npx tsc --noEmit`（编译检查）

### 8.2 测试用例

#### TC-001: login-html 端点正常返回 JSON 包裹的 HTML

- **场景**：正常路径
- **前置条件**：后端启动，教务系统可达
- **操作步骤**：`curl http://localhost:8000/api/proxy/login-html`
- **预期结果**：200，Content-Type 为 `application/json`，响应体为 `{"html": "<!DOCTYPE html>..."} `（`html` 字段为字符串，内含 `<form>` 标签、CSS/JS URL 已重写为代理路径）
- **清理**：无

#### TC-002: login-html 端点教务不可达

- **场景**：异常路径
- **前置条件**：后端启动，`JW_BASE_URL` 设为不可达地址
- **操作步骤**：`curl http://localhost:8000/api/proxy/login-html`
- **预期结果**：502，JSON 错误消息（`{"success": false, "error": "..."}`）
- **清理**：恢复配置

#### TC-003: 登录提交（proxy_submit 统一返回 JSON）

- **场景**：正常路径
- **前置条件**：后端启动，教务可达
- **操作步骤**：
  1. 先 GET `/api/proxy/login-html` 获取初始 Cookie
  2. 用同一 Cookie jar POST `/api/proxy/submit`，body 为 `{"username":"test","password":"test"}`
- **预期结果**：200，Content-Type 为 `application/json`，JSON 含 `success` 字段
- **清理**：无

#### TC-004: 前端编译通过

- **场景**：构建验证
- **前置条件**：所有代码变更已写入
- **操作步骤**：`cd frontend && npx tsc --noEmit && npm run build`
- **预期结果**：TypeScript 0 错误，Vite 构建成功
- **清理**：删除 `dist/`

#### TC-005: 未登录状态拦截（回归）

- **场景**：回归
- **前置条件**：后端启动，清除 session
- **操作步骤**：`curl http://localhost:8000/api/schedule`
- **预期结果**：401，`{"success":false,"error":"未登录"}`
- **清理**：无

#### TC-006: iframe 登录端点仍可用（回归）

- **场景**：回归
- **前置条件**：后端启动
- **操作步骤**：`curl http://localhost:8000/api/proxy/login`
- **预期结果**：200 或 502，返回 HTML（与 TC-001 相同行为）
- **清理**：无

#### TC-007: SSRF 防护仍有效（回归）

- **场景**：回归
- **前置条件**：后端启动
- **操作步骤**：`curl "http://localhost:8000/api/proxy/content?url=http://evil.com/hack"`
- **预期结果**：400
- **清理**：无

#### TC-008: 浏览器端到端验证（手动）

- **场景**：集成验证
- **前置条件**：前后端均启动，浏览器打开 `http://localhost:3456/login`
- **操作步骤**：
  1. 观察登录表单是否内联渲染（非 iframe）
  2. 输入凭据提交
  3. 观察是否自动跳转仪表盘
- **预期结果**：表单正常显示，提交后成功登录并跳转
- **清理**：清除浏览器 session

### 8.3 测试执行顺序

1. 环境准备
2. TC-004（前端编译）— 先确认代码无语法错误
3. TC-001 → TC-002 → TC-003（后端 API）
4. TC-005 → TC-006 → TC-007（回归）
5. TC-008（浏览器手动验证）
6. 环境清理 + 残留检查

### 8.4 进入下一阶段的强制前置条件

| 当前阶段 | 完成判定 | 不达标处理 |
|---------|---------|-----------|
| 阶段 1：P0 实现（HTML 加载 + 渲染） | TC-001/TC-002 通过 + TC-004 编译通过 + TC-005/TC-007 回归通过 | 停下报告，不进入阶段 2 |
| 阶段 2：P1 实现（表单拦截 + 轮询） | TC-003 通过 + TC-008 浏览器验证通过 | 停下报告，不进入阶段 3 |
| 阶段 3：提交 | 全部 8 个 TC 通过 + handoff update 就绪 + 摘要更新完成 | 停下报告，不提交 |

## 9. 提交约束

> ⚠️ 以下 4 项内容必须捆绑在**同一提交**内，不得分拆。

| # | 必须捆绑的内容 | 验证方式 |
|---|--------------|---------|
| 1 | 代码变更 | `git diff` 仅含 proxy.py, client.ts, LoginPage.tsx, useAuth.ts |
| 2 | 对应文件的摘要更新 | 4 个文件的摘要均反映新变更 |
| 3 | `### 被依赖` 反向关系图修复 | 消费者摘要中的依赖关系已更新 |
| 4 | handoff update（含实施评分报告） | `handoff-updates/002-原生登录表单.md` 存在且完整 |

## 10. 实施者打勾 checklist

- [ ] §1.1 已读核心风险与警告
- [ ] §2 已读触发停下报告的红线
- [ ] §3.1 `backend/routers/proxy.py` `[P0]` — 新增 `GET /api/proxy/login-html` 端点（获取重写 HTML，以 JSON 包裹返回）
- [ ] §3.1 `backend/routers/proxy.py` `[P0]` — `proxy_submit` 改为统一返回 JSON（不再返回 HTML）
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P0]` — 组件挂载时 fetch `/api/proxy/login-html` 获取 JSON，提取 `html` 字段
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P0]` — 用 Shadow DOM 内联渲染 HTML（`attachShadow` + `innerHTML`）
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P0]` — 新增 `loading` → `ready` 状态（HTML 加载完成）
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P0]` — HTML 获取失败时显示错误提示
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 注册 `submit` 事件委托拦截器（`e.preventDefault()` + 提取 FormData）
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 拦截后调用 `submitLogin()` 走 AJAX 通道
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — AJAX 提交成功后启动轮询检测登录状态
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 提交按钮禁用状态（loading 时）
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 移除 `<iframe>` 元素及相关逻辑
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 移除 postMessage 事件监听
- [ ] §3.1 `frontend/src/pages/LoginPage.tsx` `[P1]` — 更新「遇到问题？」折叠区内容
- [ ] §3.1 `frontend/src/api/client.ts` `[P1]` — `submitLogin()` 签名改为接受 `Record<string, string>` 字段对象
- [ ] §3.1 `frontend/src/api/client.ts` `[P1]` — 保留 `submitLogin(username, password)` 旧签名作为 convenience wrapper
- [ ] §3.1 `frontend/src/hooks/useAuth.ts` `[P2]` — `login()` 签名改为接受 `Record<string, string>` 字段对象
- [ ] §5.1 代码量漂移检查：实际变更量在 ±20% 内（+56 ~ +84 行）
- [ ] §6 关键质量要求：Shadow DOM 初始化在 useEffect 中一次执行；密码不在 state 中存储；HTML 获取成功不自动轮询
- [ ] §8.1 测试环境 `/tmp/test-002/` 已准备
- [ ] §8.2 TC-001 已执行并通过
- [ ] §8.2 TC-002 已执行并通过
- [ ] §8.2 TC-003 已执行并通过
- [ ] §8.2 TC-004 已执行并通过
- [ ] §8.2 TC-005 已执行并通过
- [ ] §8.2 TC-006 已执行并通过
- [ ] §8.2 TC-007 已执行并通过
- [ ] §8.2 TC-008 已执行并通过
- [ ] §8.3 环境已清理，项目目录无测试残留
- [ ] §8.4 阶段 1 完成判定已达标
- [ ] §8.4 阶段 2 完成判定已达标
- [ ] §8.4 阶段 3 完成判定已达标
- [ ] §9 提交约束已验证：4 项内容捆绑在同一提交中
- [ ] §10 本 checklist 全部打勾完成
