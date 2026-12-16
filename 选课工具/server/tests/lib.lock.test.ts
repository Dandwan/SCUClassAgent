import { describe, expect, it } from "vitest";

import {
  KeyedMutex,
  keyedLock,
  withKeyLock,
} from "../src/lib/lock.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("KeyedMutex", () => {
  it("同一 key 串行执行", async () => {
    const mutex = new KeyedMutex();
    const order: string[] = [];

    await Promise.all([
      mutex.run("same", async () => {
        order.push("a-start");
        await delay(20);
        order.push("a-end");
      }),
      mutex.run("same", async () => {
        order.push("b-start");
        await delay(1);
        order.push("b-end");
      }),
      mutex.run("same", () => {
        order.push("c");
      }),
    ]);

    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end", "c"]);
  });

  it("不同 key 可并发执行", async () => {
    const mutex = new KeyedMutex();
    let active = 0;
    let maxActive = 0;

    const run = (key: string) =>
      mutex.run(key, async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await delay(10);
        active -= 1;
      });

    await Promise.all([run("a"), run("b"), run("c")]);
    expect(maxActive).toBe(3);
  });

  it("任务抛错后锁仍可继续使用", async () => {
    const mutex = new KeyedMutex();

    await expect(
      mutex.run("k", async () => {
        await delay(1);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const value = await mutex.run("k", () => 42);
    expect(value).toBe(42);
  });

  it("执行期间 isLocked 为 true，完成后清理", async () => {
    const mutex = new KeyedMutex();
    expect(mutex.isLocked("k")).toBe(false);

    const task = mutex.run("k", async () => {
      expect(mutex.isLocked("k")).toBe(true);
      await delay(5);
    });
    await task;

    expect(mutex.isLocked("k")).toBe(false);
    expect(mutex.size).toBe(0);
  });

  it("withKeyLock 使用默认锁表", async () => {
    const order: number[] = [];
    await Promise.all([
      withKeyLock("default", async () => {
        order.push(1);
        await delay(5);
        order.push(2);
      }),
      withKeyLock("default", () => {
        order.push(3);
      }),
    ]);
    expect(order).toEqual([1, 2, 3]);
    expect(keyedLock.isLocked("default")).toBe(false);
  });
});
