# 选课工具/server/src/lib/lock.ts

## 功能

按 key 的异步互斥锁，对应原 Python 各模块的 `asyncio.Lock` 用法。`KeyedMutex.run(key, task)` 保证同一 key 的任务串行、不同 key 并发；任务抛错不污染后续任务；空闲 key 在 finally 中自动清理。提供默认全局锁表 `keyedLock` 与便捷函数 `withKeyLock`。

## 关系

### 被依赖

- `选课工具/server/tests/lib.lock.test.ts` — 串行/并发/异常恢复用例

## 关键词

### 类

- `KeyedMutex` — `run` / `isLocked` / `size` / `clear`

### 函数

- `withKeyLock(key, task, mutex?)` — 默认锁表上的串行执行
- `keyedLock` — 全局默认锁表

## 被依赖

<!-- 无已知消费者 -->

