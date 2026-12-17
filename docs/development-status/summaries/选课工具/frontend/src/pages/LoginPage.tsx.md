# frontend/src/pages/LoginPage.tsx

## 功能

登录页面。从后端 `/api/proxy/login-html` 获取教务登录页的 HTML，用 Shadow DOM 内联渲染（替代原有的 iframe 方案）。通过事件委托拦截表单提交，走 AJAX 通道完成登录。

状态机：`loading`（加载 HTML）→ `ready`（内联渲染完成，等待用户操作）→ `waiting`（已提交表单，轮询检测中）→ `success`（登录成功，1s 后跳转）/ `timeout`（轮询超时）。

提供六态视觉反馈：加载中、就绪（显示内联表单）、等待登录、登录成功、超时、错误提示。底部提供「遇到问题？」兜底方案折叠面板。登录表单提交期间显示覆盖层 loading 状态。

登录凭据保存与自动填充（任务 003，任务 013 s2 改为服务端存储）：

- React state 只保存账号元信息 `accounts: SavedCredentialMeta[]` 与 `selectedUsername`，**密码不进入 state**；额外维护 `accountsLoading` 与 `accountError`。
- 挂载时先调用 `migrateLegacyCredentials()` 一次性迁移旧 localStorage 凭据，再异步 `listCredentialMetas()` 加载账号列表；加载期间显示「正在读取已保存账号…」，读取失败显示可读错误且不影响页面其余部分。
- Shadow DOM 就绪（`status === 'ready'` 且 `shadowRoot` 存在）后，通过 `resolveCredential(selectedUsername)` 从服务端解析密码并自动填充；切换下拉框时重新解析填充，effect 卸载后放弃写入。
- 容器上方工具栏：无账号时提示「登录成功后会自动保存账号密码，加密保存在本机应用数据目录。」；有账号时显示下拉框（仅用户名）+「一键填充」「删除该账号」「清除全部」。切换下拉框即填充；删除与清空均为 `await` 服务端调用，删除后选中最近使用项并填充，无剩余账号时清空表单并隐藏工具栏；「清除全部」经 `window.confirm` 后清空服务端凭据与表单。
- 仅在 `submitLogin` 返回 `success: true` 时，从 FormData 提取键名含 username / password 的字段调用 `upsertCredential`；不保存验证码、tokenValue。登录失败、异常、兜底新窗口登录均不保存。
- 自动填充只写值、不提交，不触碰验证码字段。轮询、跳转、兜底手动检测逻辑保持不变。
- 错误提示统一经 `errorText()` 输出可读文案，不拼接或回显密码；底部风险提示改为「账号密码加密保存在本机应用数据目录」。

## 关系

### 调用 / 引用

- `api/client.ts` — 调用 `checkLoginStatus()`、`submitLogin()`
- `utils/credentialStore.ts` — 调用 `migrateLegacyCredentials()`、`listCredentialMetas()`、`resolveCredential()`、`upsertCredential()`、`removeCredential()`、`clearCredentials()`，并导入类型 `SavedCredentialMeta`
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
- `saveCredentialFromFields` — 登录成功后异步 upsert 并同步 accounts / selectedUsername，失败只记录可读提示
- `handleRemoveAccount` / `handleClearAll` / `fillSelected` — 工具栏异步交互（await 服务端凭据 API）

## 被依赖

<!-- 无已知消费者 -->

## 任务 010 s6 / s12（重设计）

- 新视觉：左侧品牌区 + 右侧登录卡，保留 Shadow DOM 渲染、表单拦截、轮询、多账号自动填充/删除/清空与风险提示。
- 登录壳右列 900px，容纳校方登录页宽度；s12 增加页面内边距（移动端 16px），避免表单挤出卡片。

## 任务 013 s2（凭据服务端化）

- 账号密码不再写入 localStorage：列表、解析、保存、删除、清空全部改为 `await` 服务端 `/api/credentials*`，密码只在填充瞬间使用、不进入 state。
- 挂载时一次性迁移旧 localStorage 凭据；迁移与列表加载均为异步，渲染不阻塞。
- 工具栏增加加载态与独立账号错误提示；清除全部后账号列表为空，工具栏自动隐藏。
