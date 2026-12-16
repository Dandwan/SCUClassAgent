# 选课工具/server/tests/lib.text.test.ts

## 功能

`lib/text.ts` 的 Vitest 用例：Content-Type 提取 charset 并归一化 GBK、显式 charset 解码、未声明时 UTF-8 优先、非法 UTF-8 回退 GB18030（若运行环境不支持 GB18030 解码器则跳过）。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/text.ts` — decodeBuffer / charsetFromContentType

## 关键词

### 用例分组

- charset 提取 / 显式解码 / UTF-8 优先 / GB18030 回退

## 被依赖

<!-- 无已知消费者 -->

