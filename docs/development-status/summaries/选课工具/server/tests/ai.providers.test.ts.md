# 选课工具/server/tests/ai.providers.test.ts

## 功能

AI 上游存储与连接测试（任务 012 s7），移植 `backend/tests/test_ai_providers.py` 的存储与连接用例，并把原路由级 HTTP 断言下沉到服务层（路由状态码由 s9 覆盖）：

- 存储：创建返回脱敏模型、文件只存密文、文件/目录权限 0600/0700、无 Key 创建、字段与 Key 更新/清除、单 active、删除 active 后无 active、缺失上游报 `ProviderNotFoundError`、client 隔离、8 路并发原子写、损坏文件隔离 `.corrupt-*`、主密钥更换后 `SecretDecryptError`、`ActiveProvider` 的 JSON/inspect 不泄漏 Key、列表字段集合与旧版一致。
- 契约：空更新对象解析为空（供路由 400）、非法 `base_url` 被 schema 拒绝（供路由 422）。
- 连接测试：注入 `fetch` 覆盖支持 tools、无可视工具调用、401 认证失败、显式临时配置、缺 Key / 缺目标、上游不存在，以及超时映射「连接超时」；断言请求带 `Bearer <占位 Key>` 且结果不含 Key。
- 任务 018 s4：补充 400 明确不支持（`tools is not supported`）提示「明确不支持」、400 普通参数错误（`Invalid tools parameter`）不误判为不支持；200 无工具调用提示区分「未返回工具调用」与「明确不支持」。
- 所有数据在系统临时目录，不访问真实上游与真实 API Key。

## 关系

### 调用 / 引用

- `选课工具/server/src/ai/providers.ts` — 被测模块。
- `选课工具/server/src/ai/crypto.ts` — `ensureMasterKey` 与解密错误类型。
- `vitest`、`node:fs/promises`、`node:os`、`node:path`、`node:util`、全局 `fetch`/`Response`（测试注入）。

### 被依赖

- 无。

## 关键词

### 导出

- 无（测试文件）。

### 安全

- 占位 Key / 注入 fetch 不联网 / 响应与日志脱敏 / 原子写与 client 隔离

## 被依赖

<!-- 无已知消费者 -->

