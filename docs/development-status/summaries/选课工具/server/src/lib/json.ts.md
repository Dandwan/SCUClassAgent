# 选课工具/server/src/lib/json.ts

## 功能

原子 JSON/文本读写基础设施，对齐原 Python 运行数据的落盘方式：

- `writeFileAtomic`：同目录临时文件写入、显式 `chmod` 到 0600、文件 `fsync`、`rename` 原子替换；失败清理临时文件；
- `writeJsonFileAtomic`：默认 2 空格缩进、保留非 ASCII、默认不追加末尾换行；
- `readJsonFile`：文件不存在返回 null，非法 JSON 抛 `SyntaxError`；
- `readJsonFileOr`：缺失或非法时返回 fallback；
- `ensureDir` / `removeFileIfExists`：目录创建（仅新建时设权限）与安全删除。

默认文件权限 0600、目录 0700。

## 关系

### 调用 / 引用

- `node:crypto` — 临时文件随机后缀
- `node:fs/promises` — 读、写、rename、chmod、unlink

### 被依赖

- `选课工具/server/tests/lib.json.test.ts` — 原子写、权限与回退用例

## 关键词

### 函数

- `writeFileAtomic(filePath, text, options)` — 原子文本写
- `writeJsonFileAtomic(filePath, value, options)` — 原子 JSON 写
- `readJsonFile(filePath)` — 读取或 null
- `readJsonFileOr(filePath, fallback)` — 容错读取
- `ensureDir(directory, mode)` — 递归创建目录
- `removeFileIfExists(filePath)` — 删除文件

### 选项

- `AtomicWriteOptions.mode` — 默认 0600
- `AtomicWriteOptions.dirMode` — 默认 0700
- `AtomicWriteOptions.indent` — 默认 2
- `AtomicWriteOptions.trailingNewline` — 默认 false

## 被依赖

<!-- 无已知消费者 -->

