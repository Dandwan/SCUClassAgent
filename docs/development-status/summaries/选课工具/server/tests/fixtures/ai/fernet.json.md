# 选课工具/server/tests/fixtures/ai/fernet.json

## 功能

Fernet 互操作测试夹具（任务 012 s7），由 conda `scu_class` 环境的 Python `cryptography` 50.0.2 在固定主密钥下生成：

- `key`：`base64url(bytes(range(32)))` 的 32 字节测试主密钥（44 字符带填充）。
- `token`：`Fernet(key).encrypt(plaintext)` 生成的密文，用于断言 TS `decryptSecret` 能解密 Python 密文。
- `plaintext`：占位测试明文 `unit-test-api-key-fixture-abc123`，不含任何真实 API Key。
- `generated_by` / `note`：来源与脱敏说明。

## 关系

### 调用 / 引用

- 无（静态数据）。

### 被依赖

- `选课工具/server/tests/ai.crypto.test.ts` — 「可解密 Python cryptography 生成的密文 fixture」用例。

## 关键词

### 导出

- JSON 字段：`key`、`token`、`plaintext`、`generated_by`、`note`

### 安全

- 固定测试主密钥 / 占位明文 / 无真实 API Key

## 被依赖

<!-- 无已知消费者 -->

