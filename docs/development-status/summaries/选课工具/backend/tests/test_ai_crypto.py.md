# tests/test_ai_crypto.py

## 功能

本机主密钥与 Fernet 加解密测试（任务 006 s3，对应提案 T4）。标准库 `unittest`，每个用例使用独立临时目录并临时覆盖 `settings.ai_master_key_path` / `ai_config_dir`。

- `TestMasterKeyFile`：首次调用自动生成密钥；目录 0700、文件 0600；重复调用幂等；权限过宽（0644）报 `MasterKeyPermissionError`；密钥内容非法或为空报 `MasterKeyError`。
- `TestSecretCrypto`：加解密往返、空串往返；密文不含明文；换用另一主密钥解密报 `SecretDecryptError`；畸形 token 报错。
- 所有测试 Key 均为占位值，不涉及真实 API Key。

## 关系

### 调用 / 引用

- `ai/crypto.py` — `ensure_master_key`、`load_fernet`、`encrypt_secret`、`decrypt_secret` 与异常
- `config.py` — 覆盖 `ai_master_key_path`、`ai_config_dir`

### 被导入

- `unittest discover` 自动发现

## 被依赖

<!-- 无已知消费者 -->

