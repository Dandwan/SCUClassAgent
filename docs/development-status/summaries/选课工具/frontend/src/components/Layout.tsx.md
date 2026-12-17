# frontend/src/components/Layout.tsx

## 功能

页面布局壳组件（任务 010 s1 重做）。

- 新顶栏：品牌（SCU 选课）、主导航（概览/可选课程/我的课表/模拟课表/评价库/设置）、抢课状态栏、打开教务处、AI 助手开关与退出登录；当前路由用 `NavLink` 高亮。
- 打开教务处使用同源路径：`window.open('/student/courseSelect/selectCourse/index', '_blank', 'noopener')`，复用签名 `sid` 与教务 Cookie，不更换 host（任务 013 s2；任务 015 修正入口路径，登录态下 `/student/index` 返回 404）。
- AI 侧栏开关写入 `localStorage`（键 `scuclass.ai.open`），默认打开、刷新保持；≤900px 同时渲染遮罩，点击关闭。
- 布局：`.app-shell` 横向 flex，`.app` 为内容列，`AiSidebar` 作为右侧列参与布局（桌面挤压、移动覆盖由 `styles/layout.css` 控制）。
- 保留退出登录、`GrabTaskBar`（含 ErrorBoundary 兜底）与登录守卫。

## 关系

### 调用 / 引用

- `hooks/useAuth.ts` — 登录状态与退出
- `components/AiSidebar.tsx` — 全局 AI 侧栏，`open`/`onClose` 由本地状态控制
- `components/GrabTaskBar.tsx` — 顶栏抢课状态
- `components/ErrorBoundary.tsx` — 抢课状态栏异常兜底
- `react-router-dom` — `Link`/`NavLink`/`Outlet`/`useNavigate`

## 关键词

### 组件

- `Layout` — 页面布局壳，使用 `Outlet` 渲染子路由
- `NAV_ITEMS` — 主导航配置
- `readAiOpen()` / `AI_OPEN_KEY` — AI 开关持久化

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s12（收尾修复）

- `aiOpen` 变化时同步 `document.body.classList.toggle('ai-open', ...)`，供 fixed 抽屉在桌面端让出 420px 的 AI 侧栏宽度。

## 任务 013 s2（打开教务处同源）

- 移除硬编码 `http://localhost:8000/`，改为同源 `/student/courseSelect/selectCourse/index` 新窗口打开（`noopener`），避免不同 host 导致 `sid` Cookie 不共享而重新登录；该路径在登录态下返回教务选课主页（200）。
