# frontend/src/utils/credentialStore.ts

## 功能

登录凭据本地存储工具。使用 `localStorage` 明文保存登录账号密码（用户明确选择的方案），仅供登录页读写。不依赖 React，不涉及网络请求。

## 存储

- 存储键：`scuclass.login.credentials.v1`
- 数据结构：JSON 数组，每项 `{ username: string, password: string, lastUsedAt: number }`
- 排序：读写时均按 `lastUsedAt` 降序，最近使用在前。
- 排序确定性：`upsertCredential` 将 `lastUsedAt` 置为 `max(Date.now(), 现有最大值 + 1)`，同一毫秒内连续写入也能保证最近账号排第一。

## 导出

### 类型

- `SavedCredentialMeta` — `{ username, lastUsedAt }`，供 UI 列表与下拉框使用，**不含密码**
- `SavedCredential` — `{ username, password, lastUsedAt }`，仅供填充瞬间使用

### 函数

- `listCredentialMetas()` — 返回按最近使用降序的账号元信息列表
- `getCredential(username)` — 按用户名取完整凭据，不存在返回 `null`
- `upsertCredential(username, password)` — 新增或更新该账号（去重、刷新 `lastUsedAt`），返回新的元信息列表
- `removeCredential(username)` — 删除单个账号，返回剩余元信息列表
- `clearCredentials()` — 清空全部凭据

## 健壮性

- `JSON.parse` 失败、顶层不是数组、条目字段类型非法时，过滤非法条目并降级为空/合法列表。
- `localStorage` 读异常（访问被禁）不抛出，返回空列表；写异常（隐私模式/配额）静默降级，最多输出一条不含凭据内容的 `console.warn`。
- 不打印任何 username / password 值，不发起网络请求。

## 关系

### 被导入

- `pages/LoginPage.tsx` — 初始化账号列表、自动填充、登录成功后保存、删除与清空

## 被依赖

<!-- 无已知消费者 -->

