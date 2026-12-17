# 选课工具/server/tests/credentials.store.test.ts

## 功能

`credentials/store.ts` 的 Vitest 用例，使用临时凭据文件与临时 Fernet 主密钥，不使用真实凭据：

- 密码只以密文落盘，磁盘与列表均不含明文；
- `resolve` 返回解密密码并推进 `lastUsedAt`；
- 同一用户名去重、降序排列、同毫秒写入仍严格单调递增；
- 用户名 trim 与空用户名拒绝；
- 损坏 JSON 隔离为 `.corrupt-<ts>` 后从空列表恢复；
- 文件 0600 / 目录 0700（非 Windows）；
- `clearCredentials` 清空账号并保留空结构。

## 关系

### 调用 / 引用

- `选课工具/server/src/credentials/store.ts` — `CredentialStore`
- `node:fs/promises` — 临时目录、读取落盘内容与权限检查

## 关键词

### 用例分组

- 密文落盘 / 解密 / 去重排序 / 用户名校验 / 损坏隔离 / 权限 / 清空

## 被依赖

<!-- 无已知消费者 -->
