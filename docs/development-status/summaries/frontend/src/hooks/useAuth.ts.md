# frontend/src/hooks/useAuth.ts

## 功能

认证状态 Hook。管理登录状态，提供 `{isLoggedIn, login, logout, loading, checking, error}`。初始化时自动检查登录状态；登录时提交表单（接受 `Record<string, string>` 字段对象）并验证结果。

`login()` 签名在任务 002 中从 `(username, password)` 改为接受 `Record<string, string>` 字段对象，直接透传给 `submitLogin()`。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `checkLoginStatus()`、`submitLogin()`

### 被导入

- `App.tsx` — 用于 ProtectedRoute 的权限校验
- `components/Layout.tsx` — 获取登录状态

## 关键词

### 函数

- `useAuth()` — 返回 `{isLoggedIn, login, logout, loading, checking, error}`

## 被依赖

<!-- 无已知消费者 -->

