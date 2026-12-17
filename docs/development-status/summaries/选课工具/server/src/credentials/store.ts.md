# 选课工具/server/src/credentials/store.ts

## 功能

本地登录凭据存储（任务 013 s1）。文件结构 `{ version: 1, items: [{ username, password: <Fernet token>, lastUsedAt }] }`，默认落盘 `settings.credentialsFile`（`<dataDir>/credentials.json`）。

- 密码只经 `ai/crypto.ts` 的 `encryptSecret` 加密后落盘，文件 0600、目录 0700，原子写；
- 列表只返回 `{ username, lastUsedAt }`，绝不返回密码或密文；
- `resolveCredential` 是唯一解密出口，并在解析时更新最近使用时间；
- 同一文件读改写由 `KeyedMutex` 串行；用户名 trim 后为空抛 400；
- `lastUsedAt` 为 ISO 8601，保存/解析时严格单调递增，列表按降序；
- 损坏 JSON 或结构非法时改名为 `.corrupt-<ts>` 后从空列表恢复，保留可解析条目。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/crypto.ts` — `encryptSecret` / `decryptSecret`
- `选课工具/server/src/config.ts` — 默认凭据文件与主密钥路径
- `选课工具/server/src/lib/json.ts` — 原子 JSON 写入、`isNodeError`
- `选课工具/server/src/lib/lock.ts` — `KeyedMutex`
- `选课工具/server/src/lib/errors.ts` — `AppError`

### 被依赖

- `选课工具/server/src/routers/credentials.ts` — 默认 `credentialStore` 与测试注入
- `选课工具/server/tests/credentials.store.test.ts` — 加解密、去重排序、损坏隔离用例

## 关键词

### 导出

- `CredentialStore` — `listCredentialMetas` / `saveCredential` / `resolveCredential` / `removeCredential` / `clearCredentials`
- `credentialStore` — 进程级默认实例
- `normalizeUsername(username)`
- 类型 `CredentialMeta` / `CredentialStoreOptions`

## 被依赖

<!-- 无已知消费者 -->
