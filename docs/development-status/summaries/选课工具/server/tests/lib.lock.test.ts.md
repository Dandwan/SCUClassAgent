# 选课工具/server/tests/lib.lock.test.ts

## 功能

`lib/lock.ts` 的 Vitest 用例：同一 key 串行、不同 key 并发、任务抛错后锁可继续使用、执行期间 `isLocked` 为 true 且完成后清理、`withKeyLock` 使用默认全局锁表。

## 关系

### 调用 / 引用

- `选课工具/server/src/lib/lock.ts` — KeyedMutex / withKeyLock

## 关键词

### 用例分组

- 串行 / 并发 / 异常恢复 / 锁状态 / 默认锁表

## 被依赖

<!-- 无已知消费者 -->

