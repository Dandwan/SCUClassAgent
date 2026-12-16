# 选课工具/server/tests/lib.hash.test.ts

## 功能

`lib/hash.ts` 的 Vitest 用例：SHA-256/MD5 已知向量、Buffer 与 Uint8Array 输入与 UTF-8 字符串一致、`clientHash` 等于 sha256 前 32 位。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/hash.ts` — sha256Hex / md5Hex / clientHash

## 关键词

### 用例分组

- sha256 / md5 / 字节输入 / clientHash

## 被依赖

<!-- 无已知消费者 -->

