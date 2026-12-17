import type { FastifyInstance } from "fastify";
import {
  access,
  mkdir,
  mkdtemp,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import {
  dataDirOpenCommand,
  storageRoutes,
  type SpawnedProcess,
  type SpawnFn,
} from "../src/routers/storage.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

interface FakeSpawn {
  spawn: SpawnFn;
  calls: Array<{ command: string; args: readonly string[] }>;
  unrefCalled: () => boolean;
}

function makeFakeSpawn(
  outcome: { type: "spawn" } | { type: "error"; error: Error },
): FakeSpawn {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  let unref = false;

  const spawnFn: SpawnFn = (command, args) => {
    calls.push({ command, args });
    const handlers: {
      error: Array<(error: Error) => void>;
      spawn: Array<() => void>;
    } = { error: [], spawn: [] };

    const child = {
      once(
        event: "error" | "spawn",
        listener: ((error: Error) => void) | (() => void),
      ) {
        if (event === "error") {
          handlers.error.push(listener as (error: Error) => void);
        } else {
          handlers.spawn.push(listener as () => void);
        }
        return child;
      },
      unref() {
        unref = true;
      },
    } as SpawnedProcess;

    setImmediate(() => {
      if (outcome.type === "spawn") {
        handlers.spawn.forEach((listener) => listener());
      } else {
        handlers.error.forEach((listener) => listener(outcome.error));
      }
    });
    return child;
  };

  return { spawn: spawnFn, calls, unrefCalled: () => unref };
}

async function makeApp(options: {
  dataDir: string;
  spawn: SpawnFn;
  platform?: NodeJS.Platform;
}): Promise<FastifyInstance> {
  const app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(storageRoutes, {
    prefix: "/api",
    dataDir: options.dataDir,
    spawn: options.spawn,
    platform: options.platform ?? "linux",
  });
  await app.ready();
  return app;
}

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scu-storage-"));
  tempDirs.push(dir);
  return dir;
}

describe("本地数据管理 API", () => {
  it("返回统一数据目录", async () => {
    const dataDir = await makeTempDir();
    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/settings/storage",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: { dataDir },
      });
    } finally {
      await app.close();
    }
  });

  it("按平台选择文件管理器并成功打开", async () => {
    expect(dataDirOpenCommand("linux")).toBe("xdg-open");
    expect(dataDirOpenCommand("darwin")).toBe("open");
    expect(dataDirOpenCommand("win32")).toBe("explorer");

    const dataDir = await makeTempDir();
    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn, platform: "linux" });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/settings/storage/open",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: { opened: true },
      });
      expect(fake.calls).toEqual([
        { command: "xdg-open", args: [dataDir] },
      ]);
      expect(fake.unrefCalled()).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("文件管理器命令缺失时返回可读错误", async () => {
    const dataDir = await makeTempDir();
    const error = new Error("spawn xdg-open ENOENT") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    const fake = makeFakeSpawn({ type: "error", error });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/settings/storage/open",
      });
      expect(response.statusCode).toBe(500);
      const body = response.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain("无法打开本地数据目录");
      expect(body.error).toContain("xdg-open");
    } finally {
      await app.close();
    }
  });

  it("open/clear 仅允许回环地址访问", async () => {
    const dataDir = await makeTempDir();
    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      for (const url of [
        "/api/settings/storage/open",
        "/api/settings/storage/clear",
      ]) {
        const response = await app.inject({
          method: "POST",
          url,
          remoteAddress: "10.0.0.8",
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({
          success: false,
          error: "该接口仅允许本机访问",
        });
      }
    } finally {
      await app.close();
    }
  });

  it("清空数据目录内容、保留目录本身且不跟随符号链接", async () => {
    const root = await makeTempDir();
    const dataDir = join(root, "data");
    const outside = join(root, "outside");
    await mkdir(join(dataDir, "plans"), { recursive: true });
    await writeFile(join(dataDir, "app.json"), "{}", "utf8");
    await writeFile(join(dataDir, "plans", "plan.json"), "{}", "utf8");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "secret.txt"), "outside", "utf8");
    await symlink(outside, join(dataDir, "link-to-outside"));

    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/settings/storage/clear",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        success: true,
        data: { cleared: true, restartRequired: true },
      });
      expect((await stat(dataDir)).isDirectory()).toBe(true);
      expect(await exists(join(dataDir, "app.json"))).toBe(false);
      expect(await exists(join(dataDir, "plans"))).toBe(false);
      expect(await exists(join(dataDir, "link-to-outside"))).toBe(false);
      // 符号链接指向的外部目录内容必须保留。
      expect(await exists(join(outside, "secret.txt"))).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("数据目录不存在时清空后自动重建", async () => {
    const root = await makeTempDir();
    const dataDir = join(root, "missing-data");
    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/settings/storage/clear",
      });
      expect(response.statusCode).toBe(200);
      expect((await stat(dataDir)).isDirectory()).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("清空失败返回可读错误", async () => {
    const root = await makeTempDir();
    const dataDir = join(root, "not-a-directory");
    await writeFile(dataDir, "file", "utf8");
    const fake = makeFakeSpawn({ type: "spawn" });
    const app = await makeApp({ dataDir, spawn: fake.spawn });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/settings/storage/clear",
      });
      expect(response.statusCode).toBe(500);
      const body = response.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain("清空本地数据失败");
    } finally {
      await app.close();
    }
  });
});
