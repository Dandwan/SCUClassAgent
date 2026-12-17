# 选课工具/server/src/ai/providers.ts

## 功能

AI 上游配置存储与连接测试（任务 012 s7），对齐原 Python `ai/providers.py` 与 `routers/ai.py` 的最小 chat/tools 探测：

- 存储路径默认 `settings.aiProvidersFile`（`~/.config/scu-course-tool/ai_providers.json`），结构 `{ "version": 1, "clients": { "<sha256(client_id)[:32]>": { "providers": [...] } } }`；保留记录中的未知字段，不改写用户既有文件结构。
- 上游 CRUD：`listProviders` / `createProvider` / `updateProvider` / `deleteProvider` / `activateProvider` / `getActiveProvider` / `getProviderConfig`；同一 client 仅一个 `enabled`；删除 active 后允许无 active；更新仅改显式提供字段，`api_key` 空字符串清除。
- API Key 落盘前经 `encryptSecret` 转 Fernet 密文；对外 `AiProviderPublic` 只暴露 `has_api_key`；内部 `ActiveProvider` 通过 `toJSON` 与 `util.inspect` 隐藏 Key。
- 读写用临时文件 + `rename` 原子替换、0600/0700；同一 client 锁 + 文件级锁串行化读改写；损坏文件改名 `.corrupt-<ts>` 后回退空状态，日志不含配置内容。
- zod 契约：`aiProviderCreateSchema` / `aiProviderUpdateSchema` / `aiProviderTestRequestSchema` 对齐字段长度、去空白与 `base_url` 必须以 `http://`/`https://` 开头；更新空对象解析为空（供 s9 路由返回 400），非法 `base_url` 由 schema 拒绝（供 s9 映射 422）。
- 连接测试：`probeTools`（可注入 `fetch`、默认 15s 超时）发送强制 `noop` 工具调用的 `chat/completions` 请求，按状态码映射可读中文消息（401 认证失败、429 限流等），不返回上游原始响应体；`resolveTestTarget` 支持已保存上游与临时配置，缺目标/缺 Key 抛 `ProviderRequestError`（400），上游不存在抛 `ProviderNotFoundError`，解密失败透出 `SecretDecryptError`。
- 任务 018 s4：新增 `isExplicitToolsUnsupported(status, body)`，仅当 400/422 且响应体同时含 `not supported`/`does not support` 与 `tool`/`function` 才判为「明确不支持原生 tools」；`probeTools` 保持 200 即 `ok:true` 的成功语义，200 无工具调用提示「未返回工具调用（未明确表示不支持原生 tools）」，400/422 明确不支持时提示「上游明确不支持原生 tools」，普通 400 仍用通用状态文案。非 200 响应体只读取用于分类，不回传。

## 关系

### 调用 / 引用

- `zod` — 上游创建/更新/测试请求契约。
- `node:crypto` / `node:fs/promises` / `node:util` — 随机 id、文件读写、`inspect.custom` 隐藏 Key。
- `选课工具/server/src/config.ts` — `aiProvidersFile`、`aiMasterKeyPath`。
- `选课工具/server/src/lib/hash.ts` — `sha256Hex` 生成 client 哈希桶。
- `选课工具/server/src/lib/json.ts` — `writeJsonFileAtomic`、`isNodeError`。
- `选课工具/server/src/lib/lock.ts` — `KeyedMutex`。
- `选课工具/server/src/lib/errors.ts` — 错误消息。
- `选课工具/server/src/ai/crypto.ts` — `encryptSecret`、`decryptSecret`。

### 被依赖

- 后续 `routers/ai.ts`（s9）— providers CRUD/activate/test 端点。
- 后续 `ai/agent.ts`（s9）— `getActiveProvider` 取启用上游与解密 Key。
- `选课工具/server/tests/ai.providers.test.ts` — 存储、锁、隔离、脱敏与连接测试用例。

## 关键词

### 导出

- 契约：`aiProviderCreateSchema`、`aiProviderUpdateSchema`、`aiProviderTestRequestSchema`、`AiProviderCreate`、`AiProviderUpdate`、`AiProviderTestRequest`、`AiProviderPublic`、`AiProviderTestResult`、`ActiveProvider`
- 错误：`ProviderNotFoundError`、`ProviderStorageError`、`ProviderRequestError`
- 存储：`listProviders`、`createProvider`、`updateProvider`、`deleteProvider`、`activateProvider`、`getActiveProvider`、`getProviderConfig`
- 连接测试：`probeTools`、`resolveTestTarget`、`testProviderConnection`、`probePayload`、`PROBE_TIMEOUT_MS`、`isExplicitToolsUnsupported`
- 选项：`ProviderStoreOptions`、`ProviderTestOptions`

### 安全

- Key 仅存密文 / 响应只暴露 `has_api_key` / `ActiveProvider` 序列化与 inspect 隐藏 Key / 注入 fetch 不访问真实上游 / 无 Key 日志 / 损坏文件隔离

## 被依赖

<!-- 无已知消费者 -->

