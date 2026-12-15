# ai/providers.py

## 功能

AI 上游配置存储（任务 006 s3）。按 `client_id` 哈希隔离，把多个 OpenAI 兼容上游保存到项目外的单个 JSON：`settings.ai_providers_file`（默认 `~/.config/scu-course-tool/ai_providers.json`），结构 `{"version": 1, "clients": {<sha256(client_id)[:32]>: {"providers": [...]}}}`。

每个上游字段：`id`、`name`、`base_url`、`model`、`api_key_ciphertext`、`enabled`、`created_at`、`updated_at`。

- API Key 只保存 Fernet 密文；对外模型 `AiProviderPublic` 仅含 `has_api_key`，永不返回明文或密文。
- 同一 client 仅一个 `enabled`；`activate_provider` 关闭同 client 其他上游。
- 文件权限 0600；同目录临时文件 + `os.replace` 原子写 + fsync；目录创建时 0700。
- 同一 client 一把 `asyncio.Lock`，另有文件级锁保证共享文件跨 client 串行读写。
- 损坏 JSON 改名 `.corrupt-<ts>` 后回退空状态。
- `get_active_provider` / `get_provider_config` 返回含解密 Key 的内部 `ActiveProvider`（`repr` 隐藏 Key），仅供 Agent 与连接测试内部使用，不得直接序列化到响应。

数据契约（Pydantic）：`AiProviderCreate`、`AiProviderUpdate`、`AiProviderPublic`、`AiProviderTestRequest`、`AiProviderTestResult`。

## 关系

### 调用 / 引用

- `config.py` — 读取 `ai_providers_file`
- `ai/crypto.py` — `encrypt_secret`、`decrypt_secret`
- `starlette.concurrency` — `run_in_threadpool` 执行文件 IO

### 被导入

- `routers/ai.py` — 上游 CRUD、启用与连接测试
- `ai/agent.py`（s4 计划）— `get_active_provider`
- `tests/test_ai_providers.py`

## 关键词

### 异常

- `ProviderNotFoundError` — 上游不存在
- `ProviderStorageError` — 配置读写失败

### 函数

- `list_providers` / `create_provider` / `update_provider` / `delete_provider` / `activate_provider` — CRUD 与单 active
- `get_active_provider(client_id)` — 内部返回启用上游（含解密 Key）
- `get_provider_config(client_id, provider_id)` — 内部返回指定上游（含解密 Key）
- `_read_records` / `_mutate` — 锁内读改写
- `_public` / `_to_active` — 脱敏与解密转换
- `_read_state` / `_write_state` / `_quarantine` — JSON 原子读写与损坏隔离

## 被依赖

<!-- 无已知消费者 -->

