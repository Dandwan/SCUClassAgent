# 选课工具/server/tests/lib.json.test.ts

## 功能

`lib/json.ts` 的 Vitest 用例，全部使用 `fs.mkdtemp(os.tmpdir())` 临时目录：JSON 写入/读回、0600 文件与 0700 目录权限、覆盖写不残留临时文件、缺失文件返回 null、非法 JSON 抛错、`readJsonFileOr` 回退、安全删除、末尾换行选项。用例结束清理临时目录。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/json.ts` — 原子读写 API

## 关键词

### 用例分组

- 原子写 / 权限 / 临时文件清理 / 读取容错 / 删除

## 被依赖

<!-- 无已知消费者 -->

