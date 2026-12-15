# frontend/src/components/Layout.tsx

## 功能

页面布局壳组件。包含顶部导航栏（Logo、课表/课程导航链接、登录状态指示器/退出按钮）和 `Outlet` 主内容区域。已登录时显示完整导航，未登录时仅显示 Logo。

## 关系

### 调用 / 引用

- `hooks/useAuth.ts` — 获取登录状态、退出登录

## 关键词

### 组件

- `Layout` — 页面布局壳，使用 react-router-dom `Outlet` 渲染子路由
