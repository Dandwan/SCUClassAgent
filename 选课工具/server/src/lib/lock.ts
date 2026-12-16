/**
 * 按 key 的异步互斥锁。
 *
 * 对应原 Python 的 `asyncio.Lock` 用法：同一 client / 同一计划 / 同一评价导入 /
 * 同一 Agent 会话的读改写必须串行。不同 key 之间互不阻塞。
 */

type Task<T> = () => Promise<T> | T;

export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: Task<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.tails.set(key, tail);

    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }

  isLocked(key: string): boolean {
    return this.tails.has(key);
  }

  get size(): number {
    return this.tails.size;
  }

  clear(): void {
    // 仅清空空闲 key 的记录；仍在执行的任务会在 finally 中自行清理。
    for (const [key, tail] of this.tails) {
      void tail.finally(() => {
        if (this.tails.get(key) === tail) {
          this.tails.delete(key);
        }
      });
      this.tails.delete(key);
    }
  }
}

/** 默认全局锁表。 */
export const keyedLock = new KeyedMutex();

/** 便捷函数：在默认锁表上按 key 串行执行。 */
export function withKeyLock<T>(
  key: string,
  task: Task<T>,
  mutex: KeyedMutex = keyedLock,
): Promise<T> {
  return mutex.run(key, task);
}
