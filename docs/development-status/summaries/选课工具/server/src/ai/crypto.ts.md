# 选课工具/server/src/ai/crypto.ts

## 功能

本机主密钥与 Fernet 加解密（任务 012 s7），对齐原 Python `ai/crypto.py` 与 `cryptography.fernet` 双向兼容：

- 主密钥路径默认 `settings.aiMasterKeyPath`（`~/.config/scu-course-tool/ai_master.key`）；首次使用自动创建目录（0700）与密钥文件（0600），用 `O_EXCL` 原子创建，进程内按路径再串行一次，避免并发读到半写入文件。
- 校验密钥文件归属与权限：组/其他用户可访问时报 `MasterKeyPermissionError`；空文件、非法 base64、长度不是 32 字节、缺失 base64 填充、非 32 字节密钥均报 `MasterKeyError`（与 Python Fernet 一致）。
- `Fernet`：token 结构为 `base64url(0x80 || 时间戳 8 字节大端 || IV 16 || AES-128-CBC 密文 || HMAC-SHA256 32)`；key 前 16 字节签名、后 16 字节加密；输出带 `=` 填充与 Python 一致；解密用常量时间 HMAC 校验、AES-128-CBC 自动 PKCS#7 去填充、严格 UTF-8 解码。
- `encryptSecret` / `decryptSecret`：明文/密文错误显式抛出可读中文错误，不泄漏内容；解密失败统一 `SecretDecryptError`。
- 不打印任何日志；异常消息只描述状态，不含明文、密文或密钥。

## 关系

### 调用 / 引用

- `node:crypto` — AES-128-CBC、HMAC-SHA256、随机 IV/密钥、`timingSafeEqual`。
- `node:fs/promises` — 目录/密钥文件创建、权限校验、读取与失败清理。
- `node:path` — 密钥父目录。
- `选课工具/server/src/lib/lock.ts` — 同一密钥路径的首次创建串行化。
- `选课工具/server/src/lib/json.ts` — `isNodeError`。
- `选课工具/server/src/config.ts` — `aiMasterKeyPath`。

### 被依赖

- `选课工具/server/src/ai/providers.ts` — API Key 落盘前加密、读取启用/测试上游时解密。
- `选课工具/server/tests/ai.crypto.test.ts` — 主密钥权限、并发创建、往返与 Python fixture 互操作。
- 后续 `ai/agent.ts` 与 `routers/ai.ts`（s9）复用解密后的上游配置。

## 关键词

### 导出

- 错误：`CryptoError`、`MasterKeyPermissionError`、`MasterKeyError`、`SecretDecryptError`
- 类：`Fernet`
- 函数：`generateFernetKey`、`ensureMasterKey`、`loadFernet`、`encryptSecret`、`decryptSecret`

### 安全

- 0600/0700 权限 / `O_EXCL` 原子创建 / 归属与权限校验 / 常量时间 HMAC / 无敏感日志 / 双向 Fernet 兼容

## 被依赖

<!-- 无已知消费者 -->

