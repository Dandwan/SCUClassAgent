# 选课工具/server/src/lib/sse.ts

## 功能

SSE 编码与增量解析。

- `encodeSseEvent(event, data)` 输出 `event: <name>\ndata: <json>\n\n`，与 Python `_sse()` 一致，保留非 ASCII；BigInt 转字符串；
- `encodeSseComment` 输出心跳注释；
- `SseParser` 支持跨 chunk 增量解析、CRLF/CR/LF、多行 data、注释、id/retry 字段，末尾缺少空行时可用 `flush()` 冲刷；
- `parseSseText` 一次性解析整段文本。

## 关系

### 被依赖

- `选课工具/server/tests/lib.sse.test.ts` — 编解码与跨 chunk 用例

## 关键词

### 类型

- `SseEvent` — `event`、`data`、可选 `id`、`retry`

### 函数

- `encodeSseEvent` / `encodeSseComment` / `parseSseText`
- `SseParser.feed` / `SseParser.flush`

## 被依赖

<!-- 无已知消费者 -->

