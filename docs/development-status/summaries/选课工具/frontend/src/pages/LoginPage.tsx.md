# frontend/src/pages/LoginPage.tsx

## 功能

登录页面。从后端 `/api/proxy/login-html` 获取教务登录页的 HTML，用 Shadow DOM 内联渲染（替代原有的 iframe 方案）。通过事件委托拦截表单提交，走 AJAX 通道完成登录。

状态机：`loading`（加载 HTML）→ `ready`（内联渲染完成，等待用户操作）→ `waiting`（已提交表单，轮询检测中）→ `success`（登录成功，1s 后跳转）/ `timeout`（轮询超时）。

提供六态视觉反馈：加载中、就绪（显示内联表单）、等待登录、登录成功、超时、错误提示。底部提供「遇到问题？」兜底方案折叠面板。登录表单提交期间显示覆盖层 loading 状态。

登录凭据保存与自动填充（任务 003）：

- React state 只保存账号元信息 `accounts: SavedCredentialMeta[]` 与 `selectedUsername`，**密码不进入 state**。
- Shadow DOM 就绪（`status === 'ready'` 且 `shadowRoot` 存在）后，自动填充 `selectedUsername` 对应凭据。
- 容器上方工具栏：无账号时提示「登录成功后会自动保存账号密码到本机浏览器」；有账号时显示下拉框（仅用户名）+「一键填充」「删除该账号」「清除全部」。切换下拉框即填充；删除当前账号后选中最近使用项并填充，无剩余账号时清空表单；「清除全部」经 `window.confirm` 后清空 localStorage 与表单。工具栏下方常驻「账号密码仅保存在本机浏览器，请勿在公用设备上使用。」。
- 仅在 `submitLogin` 返回 `success: true` 时，从 FormData 提取键名含 username / password 的字段调用 `upsertCredential`；不保存验证码、tokenValue。登录失败、异常、兜底新窗口登录均不保存。
- 自动填充只写值、不提交，不触碰验证码字段。轮询、跳转、兜底手动检测逻辑保持不变。
- 自动填充 effect 依赖 `status` 与 `selectedUsername`；提交 effect 依赖 `status` 与 `saveCredentialFromFields`。Playwright 离线端到端已验证自动填充、切换账号、一键填充、删除、清除全部与登录成功保存。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `checkLoginStatus()`、`submitLogin()`
- `utils/credentialStore.ts` — 调用 `listCredentialMetas()`、`getCredential()`、`upsertCredential()`、`removeCredential()`、`clearCredentials()`，并导入类型 `SavedCredentialMeta`
- `react-router-dom` — 使用 `useNavigate()`

## 关键词

### 组件

- `LoginPage` — Shadow DOM 内联渲染登录页，含事件委托表单拦截、轮询检测、凭据自动填充与工具栏

### 函数

- `queryUsernameInput(root)` — 定位用户名输入框：优先 `input[name="j_username"]`，兜底文本/未声明 type
- `queryPasswordInput(root)` — 定位密码输入框：优先 `input[name="j_password"]`，兜底 `input[type="password"]`
- `setInputValue(input, value)` — 用原生 value setter 写入并派发冒泡 input/change
- `fillCredentialIntoForm(root, username, password)` — 填充账号密码，字段缺失返回 false
- `clearFormFields(root)` — 清空用户名与密码（不触碰验证码）
- `extractCredentialFields(fields)` — 从提交字段提取含 username/password 键的值
- `saveCredentialFromFields` — 登录成功后 upsert 并同步 accounts / selectedUsername
- `handleRemoveAccount` / `handleClearAll` / `fillSelected` — 工具栏交互

## 被依赖

<!-- 无已知消费者 -->


## 任务 010 s6 / s12（重设计）

- 新视觉：左侧品牌区 + 右侧登录卡，保留 Shadow DOM 渲染、表单拦截、轮询、多账号自动填充/删除/清空与风险提示。
- 登录壳右列 900px，容纳校方登录页宽度；s12 增加页面内边距（移动端 16px），避免表单挤出卡片。
