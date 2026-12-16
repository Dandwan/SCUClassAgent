# 选课工具/server/src/lib/hash.ts

## 功能

哈希帮助函数：`sha256Hex` / `md5Hex` 支持字符串、Buffer、Uint8Array、ArrayBuffer 输入；字符串按 UTF-8 编码。`clientHash(clientId)` 返回 `sha256(client_id)[:32]`，用于计划/AI/会话的客户端隔离文件名。

## 关系

### 调用 / 引用

- `node:crypto` — createHash

### 被依赖

- `选课工具/server/tests/lib.hash.test.ts` — 已知向量与输入类型用例

## 关键词

### 函数

- `sha256Hex(input)` — SHA-256 hex
- `md5Hex(input)` — MD5 hex（教务 encodePass 规则复用）
- `clientHash(clientId, length=32)` — 客户端隔离哈希

## 被依赖

<!-- 无已知消费者 -->

