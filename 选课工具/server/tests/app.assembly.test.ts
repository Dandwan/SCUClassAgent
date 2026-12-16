import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import {
  NetworkSettingsController,
  NetworkSettingsStore,
} from "../src/networkSettings.js";
import type { JwSessionClient } from "../src/proxy/session.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

interface ProxyCall {
  target: string;
  method?: string;
  body?: Buffer;
}

async function setup(options: { proxy?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "scu-app-assembly-"));
  tempDirs.push(dir);
  const staticDir = join(dir, "dist");
  await mkdir(join(staticDir, "assets"), { recursive: true });
  await writeFile(
    join(staticDir, "index.html"),
    "<!doctype html><html><body>spa-index</body></html>",
    "utf8",
  );
  await writeFile(join(staticDir, "assets", "app.js"), "console.log('ok')", "utf8");
  await writeFile(join(staticDir, "favicon.svg"), "<svg></svg>", "utf8");

  const calls: ProxyCall[] = [];
  const client = {
    fetch: async (target: string, init?: { method?: string; body?: Buffer }) => {
      calls.push({ target, method: init?.method, body: init?.body });
      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ proxied: true })),
        url: target,
        setCookie: [],
      };
    },
  } as unknown as JwSessionClient;

  const controller = await NetworkSettingsController.create({
    store: new NetworkSettingsStore(join(dir, "app.json")),
    rebind: async () => undefined,
  });

  const app = await createApp({
    cookieSecret: "test-secret",
    staticDir,
    enableTransparentProxy: options.proxy !== false,
    proxyManager: { getOrCreate: async () => client },
    network: { controller },
  });

  return { app, staticDir, calls };
}

describe("createApp 装配优先级", () => {
  it("健康检查优先于透明代理", async () => {
    const { app } = await setup();
    try {
      const response = await app.inject({ method: "GET", url: "/api/health" });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  it("未知 API 返回 JSON 404，不转发教务", async () => {
    const { app, calls } = await setup();
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/not-found",
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: "接口不存在",
      });
      expect(calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("静态资源与 SPA 白名单返回前端内容", async () => {
    const { app } = await setup();
    try {
      const asset = await app.inject({
        method: "GET",
        url: "/assets/app.js",
      });
      expect(asset.statusCode).toBe(200);
      expect(asset.body).toContain("console.log");

      const index = await app.inject({ method: "GET", url: "/login" });
      expect(index.statusCode).toBe(200);
      expect(index.body).toContain("spa-index");

      const root = await app.inject({ method: "GET", url: "/" });
      expect(root.statusCode).toBe(200);
      expect(root.body).toContain("spa-index");

      const favicon = await app.inject({
        method: "GET",
        url: "/favicon.svg",
      });
      expect(favicon.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("静态路径穿越被拒绝", async () => {
    // 关闭代理，确保穿越请求不会落到透明代理的 200 响应。
    const { app } = await setup({ proxy: false });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/assets/%2e%2e%2fsecret.txt",
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("其余非 API 路径透明转发教务，保留查询串与方法", async () => {
    const { app, calls } = await setup();
    try {
      const response = await app.inject({
        method: "GET",
        url: "/main/academicInfo?x=1&y=2",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ proxied: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.target).toContain("/main/academicInfo");
      expect(calls[0]?.target).toContain("x=1&y=2");
      expect(calls[0]?.method).toBe("GET");
    } finally {
      await app.close();
    }
  });

  it("关闭代理后未知非 API 路径返回 JSON 404", async () => {
    const { app } = await setup({ proxy: false });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/main/academicInfo",
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        success: false,
        error: "Not Found",
      });
    } finally {
      await app.close();
    }
  });
});
