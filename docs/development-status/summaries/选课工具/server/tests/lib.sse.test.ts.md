# 选课工具/server/tests/lib.sse.test.ts

## 功能

`lib/sse.ts` 的 Vitest 用例：事件编码格式与非 ASCII 保留、字符串 data、BigInt 处理、心跳注释；单/多事件、多行 data、CRLF 与注释、id/retry、跨 chunk 增量解析、跨 chunk CRLF、flush 末尾事件、空行不产生事件。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/sse.ts` — encodeSseEvent / SseParser / parseSseText

## 关键词

### 用例分组

- 编码 / 解析 / 增量与换行 / 字段保留

## 被依赖

<!-- 无已知消费者 -->

