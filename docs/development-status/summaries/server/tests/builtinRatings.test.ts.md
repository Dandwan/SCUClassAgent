# server/tests/builtinRatings.test.ts

## 功能

内置评价库自动导入（任务 019）的 Vitest 用例：

- 标记缺失默认导入并写 done；`autoImport=false` 不导入。
- 已完成不重复导入；用户删除评价库后不自动恢复。
- 已有数据不覆盖；zip 缺失或损坏返回 false 且不抛错。
- 使用 fflate 现场生成合法 zip，临时目录，不联网。

## 关系

### 调用 / 引用

- `server/src/builtinRatings.ts`
- `server/src/ratings/store.ts`

## 被依赖

<!-- 无已知消费者 -->

