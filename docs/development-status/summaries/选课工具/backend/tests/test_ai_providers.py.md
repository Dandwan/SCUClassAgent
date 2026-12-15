# tests/test_ai_providers.py

## 功能

AI 上游存储与 API 测试（任务 006 s3，对应提案 T5）。标准库 `unittest`，使用临时目录并覆盖 `ai_config_dir` / `ai_master_key_path` / `ai_providers_file`；测试 Key 均为占位值。

- `TestProviderStore`（`IsolatedAsyncioTestCase`）：创建返回脱敏模型且文件不含明文 Key；文件 0600、目录 0700；允许无 Key 上游；更新字段/换 Key/清空 Key；单 active 切换；删除 active 后无 active；client 隔离；8 个并发创建全部原子落盘；损坏 JSON 被隔离为 `.corrupt-*`；缺失上游抛 `ProviderNotFoundError`。
- `TestProviderRouter`（`TestClient`）：POST 创建、GET 列表字段完整且无 `api_key`/密文/明文；PATCH 更新、activate、DELETE；删除 active 后列表为空；缺失 404；空 PATCH 400；非法 base_url 422；连接测试（mock `httpx.AsyncClient`）覆盖支持 tools、无 tool_calls、401 认证失败、临时配置测试、无 Key 400，并断言响应不含 Key。

## 关系

### 调用 / 引用

- `ai/providers.py` — CRUD、激活与内部配置
- `routers/ai.py` — 挂载 `router` 做端点测试
- `config.py` — 临时覆盖 AI 配置路径
- `unittest.mock` — 替换 `routers.ai.httpx.AsyncClient`，禁止真实网络

### 被导入

- `unittest discover` 自动发现

## 被依赖

<!-- 无已知消费者 -->

