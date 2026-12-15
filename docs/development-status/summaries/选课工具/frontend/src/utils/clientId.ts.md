# frontend/src/utils/clientId.ts

## 功能

客户端标识工具（任务 005 新增）。`getClientId()` 读写 `localStorage` 键 `scuclass.client_id.v1`，用于请求头 `X-Client-Id`，让后端按浏览器隔离模拟课表数据。

标识生成优先 `crypto.randomUUID()`，不可用时退回「时间戳 base36 + 随机串」；存储值不符合后端校验 `^[A-Za-z0-9_-]{8,64}$` 时重新生成。`localStorage` 不可用（隐私模式等）时退回进程内内存标识。任何情况下都不抛错。

## 关系

### 被导入

- `api/client.ts` — `request()` 每次请求附加 `X-Client-Id`

## 关键词

### 函数

- `getClientId()` — 读取/生成并持久化客户端标识，永不抛错

### 常量

- `STORAGE_KEY` — `scuclass.client_id.v1`
- `CLIENT_ID_RE` — 后端一致的客户端标识格式校验

## 被依赖

<!-- 无已知消费者 -->

