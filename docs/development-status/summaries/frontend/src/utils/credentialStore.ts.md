# frontend/src/utils/credentialStore.ts

## 功能

登录凭据的前端异步封装（任务 013 s2）。账号密码不再写入浏览器 localStorage，全部通过同源 `/api/credentials*` 交给服务端以 Fernet 密文落盘到应用数据目录。本模块只做 Promise 封装，不依赖 React。

## 导出

### 类型

- `SavedCredentialMeta` — `{ username, lastUsedAt }`，`lastUsedAt` 为服务端 ISO 8601 字符串，**不含密码**
- `SavedCredential` — `{ username, password }`，仅在填充表单瞬间使用

### 函数

- `migrateLegacyCredentials()` — 读取旧键 `scuclass.login.credentials.v1`，按 `lastUsedAt` 从旧到新逐条调用保存接口；成功一条删除一条，失败保留旧键并停止；模块级 Promise 保证每个页面生命周期只迁移一次，不阻塞页面渲染
- `listCredentialMetas()` — `GET /api/credentials`，返回按最近使用降序的元信息列表
- `resolveCredential(username)` — `POST /api/credentials/resolve`，返回 `SavedCredential`；账号不存在（404）时返回 `null`
- `upsertCredential(username, password)` — `POST /api/credentials`，返回最新元信息列表
- `removeCredential(username)` — `POST /api/credentials/remove`，返回剩余元信息列表
- `clearCredentials()` — `POST /api/credentials/clear`

## 迁移兼容

- 旧数据为 JSON 数组，每项 `{ username, password, lastUsedAt: number }`；字段非法条目过滤。
- localStorage 不可用或 JSON 损坏时视为无旧数据；迁移失败不向调用方抛错，旧键原样保留，下次页面加载再试。
- 迁移由 LoginPage 在挂载 effect 中触发，不在模块加载时执行。

## 关系

### 调用 / 引用

- `api/client.ts` — `fetchCredentials`、`resolveCredential`、`saveCredential`、`removeCredential`、`clearCredentials`

### 被导入

- `pages/LoginPage.tsx` — 旧数据迁移、账号列表加载、自动/一键填充、删除与清空

## 被依赖

<!-- 无已知消费者 -->

