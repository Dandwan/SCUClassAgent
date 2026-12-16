# 选课工具/server/src/lib/text.ts

## 功能

字符集解码：优先按 Content-Type 的 charset 解码；未声明 charset 时先严格 UTF-8 解码，失败后回退 GB18030。`gbk` / `gb2312` / `x-gbk` 归一化为 `gb18030`；解码器不可用时最后以非严格 UTF-8 兜底，保证不抛错。`charsetFromContentType` 提取 charset 标签。

## 关系

### 调用 / 引用

- `node:util` — TextDecoder

### 被依赖

- `选课工具/server/src/lib/http.ts` — 响应文本解码
- `选课工具/server/tests/lib.text.test.ts` — UTF-8/GB18030 用例

## 关键词

### 函数

- `decodeBuffer(buffer, contentType?)` / `decodeText` — 解码字节
- `charsetFromContentType(header)` — 提取并归一化 charset

## 被依赖

<!-- 无已知消费者 -->

