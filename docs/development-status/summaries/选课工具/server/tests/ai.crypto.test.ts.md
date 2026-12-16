# 选课工具/server/tests/ai.crypto.test.ts

## 功能

主密钥与 Fernet 加解密测试（任务 012 s7），移植 `backend/tests/test_ai_crypto.py` 全部用例并新增互操作与并发用例：

- 首次使用生成密钥文件且目录 0700 / 文件 0600；重复调用幂等；权限过宽报 `MasterKeyPermissionError`；非法内容、空文件、错误长度、缺失 base64 填充报 `MasterKeyError`。
- 加解密往返（含空字符串）、token 不含明文、其他主密钥解密失败、畸形密文失败、token 为带填充 base64url。
- 并发 16 次首次创建只生成一份且内容稳定。
- 读取 `tests/fixtures/ai/fernet.json`（Python cryptography 生成的固定密钥密文）断言 TS 可解密；TS→Python 方向已在迁移期用同密钥验证并记录在文件注释。
- 全部使用系统临时目录，不访问网络与真实 API Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/crypto.ts` — 被测模块。
- `选课工具/server/tests/fixtures/ai/fernet.json` — Python 侧生成的互操作密文。
- `vitest`、`node:fs/promises`、`node:os`、`node:path`。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- Fernet 双向兼容 fixture / 0600/0700 / 并发首次创建 / 占位明文

## 被依赖

<!-- 无已知消费者 -->

