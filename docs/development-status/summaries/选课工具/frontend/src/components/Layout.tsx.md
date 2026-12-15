# frontend/src/components/Layout.tsx

## 功能

页面布局壳组件。包含顶部导航栏（Logo、首页/可选课程/我的课表/模拟课表导航链接、登录状态指示器/退出按钮）和 `Outlet` 主内容区域。已登录时显示完整导航，未登录时仅显示 Logo。任务 005 在导航中新增「模拟课表」（`/plans`）。

## 关系

### 调用 / 引用

- `hooks/useAuth.ts` — 获取登录状态、退出登录

## 关键词

### 组件

- `Layout` — 页面布局壳，使用 react-router-dom `Outlet` 渲染子路由
