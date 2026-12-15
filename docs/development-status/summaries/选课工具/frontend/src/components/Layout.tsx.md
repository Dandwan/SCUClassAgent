# frontend/src/components/Layout.tsx

## 功能

页面布局壳组件。包含顶部导航栏（Logo、首页/可选课程/我的课表/模拟课表/设置导航链接、登录状态指示器/退出按钮）和 `Outlet` 主内容区域。已登录时显示完整导航，未登录时仅显示 Logo。任务 005 在导航中新增「模拟课表」（`/plans`）；任务 006 s5 新增「设置」（`/settings`）、「🤖 AI 助手」开合按钮，并在已登录时挂载全局 `AiSidebar`。

## 关系

### 调用 / 引用

- `hooks/useAuth.ts` — 获取登录状态、退出登录
- `components/AiSidebar.tsx` — 全局 AI 右侧抽屉，`open`/`onClose` 由本地状态控制

## 关键词

### 组件

- `Layout` — 页面布局壳，使用 react-router-dom `Outlet` 渲染子路由
- `aiOpen` / `setAiOpen` — AI 侧边栏开合状态

## 被依赖

<!-- 无已知消费者 -->

