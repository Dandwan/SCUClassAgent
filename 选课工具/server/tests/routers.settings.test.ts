import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createBaseApp } from "../src/app.js";
import {
  NetworkSettingsController,
  NetworkSettingsStore,
  normalizeNetworkSettings,
} from "../src/networkSettings.js";
import { settingsRoutes } from "../src/routers/settings.js";

const tempDirs: string[] = [];

async function tempSettingsFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scu-network-settings-"));
  tempDirs.push(dir);
  return join(dir, "app.json");
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

async function buildApp(
  file: string,
  rebind: (host: string) => Promise<void>,
) {
  const controller = await NetworkSettingsController.create({
    store: new NetworkSettingsStore(file),
    rebind,
  });
  const app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(settingsRoutes, {
    prefix: "/api",
    controller,
  });
  return { app, controller };
}

describe("normalizeNetworkSettings", () => {
  it("缺省 / 非法值一律关闭", () => {
    expect(normalizeNetworkSettings(null)).toEqual({ lanAccess: false });
    expect(normalizeNetworkSettings({})).toEqual({ lanAccess: false });
    expect(normalizeNetworkSettings({ lanAccess: "true" })).toEqual({
      lanAccess: false,
    });
    expect(normalizeNetworkSettings([])).toEqual({ lanAccess: false });
  });

  it("保留布尔值", () => {
    expect(normalizeNetworkSettings({ lanAccess: true })).toEqual({
      lanAccess: true,
    });
  });
});

describe("settings network routes", () => {
  it("默认关闭；切换开启会持久化并重绑 0.0.0.0", async () => {
    const file = await tempSettingsFile();
    const rebind = vi.fn(async () => undefined);
    const { app } = await buildApp(file, rebind);
    try {
      const initial = await app.inject({
        method: "GET",
        url: "/api/settings/network",
      });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ lanAccess: false });

      const updated = await app.inject({
        method: "PUT",
        url: "/api/settings/network",
        payload: { lanAccess: true },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toEqual({ lanAccess: true });
      expect(rebind).toHaveBeenCalledWith("0.0.0.0");
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        lanAccess: true,
      });

      const after = await app.inject({
        method: "GET",
        url: "/api/settings/network",
      });
      expect(after.json()).toEqual({ lanAccess: true });
    } finally {
      await app.close();
    }
  });

  it("关闭时重绑回 127.0.0.1", async () => {
    const file = await tempSettingsFile();
    await writeFile(file, JSON.stringify({ lanAccess: true }), "utf8");
    const rebind = vi.fn(async () => undefined);
    const { app } = await buildApp(file, rebind);
    try {
      const updated = await app.inject({
        method: "PUT",
        url: "/api/settings/network",
        payload: { lanAccess: false },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toEqual({ lanAccess: false });
      expect(rebind).toHaveBeenCalledWith("127.0.0.1");
    } finally {
      await app.close();
    }
  });

  it("值未变化时不触发重绑", async () => {
    const file = await tempSettingsFile();
    const rebind = vi.fn(async () => undefined);
    const { app } = await buildApp(file, rebind);
    try {
      const updated = await app.inject({
        method: "PUT",
        url: "/api/settings/network",
        payload: { lanAccess: false },
      });
      expect(updated.statusCode).toBe(200);
      expect(rebind).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("重绑失败返回可读错误并回滚设置", async () => {
    const file = await tempSettingsFile();
    const rebind = vi.fn(async (host: string) => {
      if (host === "0.0.0.0") {
        throw new Error("地址被占用");
      }
    });
    const { app, controller } = await buildApp(file, rebind);
    try {
      const response = await app.inject({
        method: "PUT",
        url: "/api/settings/network",
        payload: { lanAccess: true },
      });
      expect(response.statusCode).toBe(500);
      const body = response.json() as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain("切换监听地址失败");
      expect(body.error).toContain("地址被占用");
      // 先尝试目标地址，失败后尝试恢复旧地址。
      expect(rebind.mock.calls.map((call) => call[0])).toEqual([
        "0.0.0.0",
        "127.0.0.1",
      ]);
      expect(controller.get()).toEqual({ lanAccess: false });
      // 设置文件不应被写入。
      const store = new NetworkSettingsStore(file);
      expect(await store.read()).toEqual({ lanAccess: false });
    } finally {
      await app.close();
    }
  });

  it("非法请求体返回 422", async () => {
    const file = await tempSettingsFile();
    const { app } = await buildApp(file, async () => undefined);
    try {
      const response = await app.inject({
        method: "PUT",
        url: "/api/settings/network",
        payload: { lanAccess: "yes" },
      });
      expect(response.statusCode).toBe(422);
      const body = response.json() as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain("请求参数校验失败");
    } finally {
      await app.close();
    }
  });
});
