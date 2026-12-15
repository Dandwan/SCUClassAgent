# frontend/src/pages/LoginPage.tsx

## 功能

登录页面。从后端 `/api/proxy/login-html` 获取教务登录页的 HTML，用 Shadow DOM 内联渲染（替代原有的 iframe 方案）。通过事件委托拦截表单提交，走 AJAX 通道完成登录。

状态机：`loading`（加载 HTML）→ `ready`（内联渲染完成，等待用户操作）→ `waiting`（已提交表单，轮询检测中）→ `success`（登录成功，1s 后跳转）/ `timeout`（轮询超时）。

提供六态视觉反馈：加载中、就绪（显示内联表单）、等待登录、登录成功、超时、错误提示。底部提供「遇到问题？」兜底方案折叠面板。登录表单提交期间显示覆盖层 loading 状态。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `checkLoginStatus()`、`submitLogin()`
- `react-router-dom` — 使用 `useNavigate()`

## 关键词

### 组件

- `LoginPage` — Shadow DOM 内联渲染登录页，含事件委托表单拦截与轮询检测逻辑
