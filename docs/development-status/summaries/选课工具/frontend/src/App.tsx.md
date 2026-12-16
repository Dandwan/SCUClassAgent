# frontend/src/App.tsx

## 功能

React 应用入口组件。配置路由：`/login` → LoginPage，`/` → DashboardPage，`/courses` → CoursesPage，`/schedule` → SchedulePage，`/plans` → PlansPage（任务 005），`/ratings` → RatingsPage（任务 010 s1 占位），`/settings` → SettingsPage（任务 006）。未登录时所有受保护路由重定向到 `/login`（ProtectedRoute 守卫）。使用 @tanstack/react-query 的 QueryClientProvider 包裹全局。

## 关系

### 调用 / 引用

- `components/Layout.tsx` — 已登录用户的页面布局
- `pages/LoginPage.tsx`、`pages/DashboardPage.tsx`、`pages/CoursesPage.tsx`、`pages/SchedulePage.tsx`、`pages/PlansPage.tsx`、`pages/RatingsPage.tsx`、`pages/SettingsPage.tsx` — 路由页面
- `hooks/useAuth.ts` — ProtectedRoute 权限守卫

## 关键词

### 组件

- `App` — 根组件，包裹 QueryClientProvider + BrowserRouter
- `ProtectedRoute` — 权限守卫组件，未登录时跳转到 /login

## 被依赖

<!-- 无已知消费者 -->
