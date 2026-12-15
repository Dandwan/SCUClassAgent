# ai/crypto.py

## 功能

本机主密钥与 Fernet 加解密（任务 006 s3）。主密钥默认位于 `settings.ai_master_key_path`（`~/.config/scu-course-tool/ai_master.key`）；首次使用自动创建配置目录（0700）与密钥文件（0600），使用 `cryptography.fernet.Fernet` 加密 API Key。

- `ensure_master_key`：目录/文件缺失时创建；已存在时校验归属与权限（组/其他用户可访问即报错），并校验密钥内容合法。
- `load_fernet`：返回 Fernet 实例。
- `encrypt_secret(plaintext, key_path=None) -> str`：返回 base64 token。
- `decrypt_secret(token, key_path=None) -> str`：`InvalidToken` 或格式错误转换为明确异常。
- 原子生成：`O_CREAT | O_EXCL` + `fsync`，多进程首次并发时只有一个创建成功，其余读取已存在密钥，避免后写覆盖。
- 日志只记录路径与事件，绝不输出明文或密文。

## 关系

### 调用 / 引用

- `config.py` — 读取 `ai_master_key_path`
- `cryptography.fernet` — `Fernet`、`InvalidToken`

### 被导入

- `ai/providers.py` — 加密/解密上游 API Key
- `routers/ai.py` — 捕获 `CryptoError`
- `tests/test_ai_crypto.py`、`tests/test_ai_providers.py`

## 关键词

### 异常

- `CryptoError` — 加解密错误基类（消息不含敏感内容）
- `MasterKeyPermissionError` — 主密钥权限/归属不安全
- `MasterKeyError` — 创建、读取失败或密钥内容非法
- `SecretDecryptError` — 密文无法解密

### 函数

- `ensure_master_key(key_path=None)` — 返回主密钥路径并确保可用
- `load_fernet(key_path=None)` — 加载 Fernet
- `encrypt_secret(plaintext, key_path=None)` — 加密
- `decrypt_secret(token, key_path=None)` — 解密
- `_create_key_file` / `_check_permissions` / `_read_key_bytes` / `_load_fernet_from_bytes` — 内部原语

## 被依赖

<!-- 无已知消费者 -->

