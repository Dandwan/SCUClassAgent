import type { FastifyInstance } from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import { CredentialStore } from "../src/credentials/store.js";
import { credentialsRoutes } from "../src/routers/credentials.js";

let app: FastifyInstance;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scu-credentials-routes-"));
  const store = new CredentialStore({
    filePath: join(dir, "credentials.json"),
    keyPath: join(dir, "ai_master.key"),
    logger: { warn: () => undefined },
  });
  app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(credentialsRoutes, { prefix: "/api", store });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

function post(url: string, payload: object, remoteAddress?: string) {
  return app.inject({ method: "POST", url, payload, remoteAddress });
}

describe("凭据 API", () => {
  it("保存、列表、resolve、删除与清空", async () => {
    const empty = await app.inject({ method: "GET", url: "/api/credentials" });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ success: true, data: { items: [] } });

    const saved = await post("/api/credentials", {
      username: "alice",
      password: "secret-password",
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json();
    expect(savedBody.success).toBe(true);
    expect(savedBody.data.items).toHaveLength(1);
    expect(savedBody.data.items[0].username).toBe("alice");
    expect(savedBody.data.items[0].lastUsedAt).toEqual(expect.any(String));
    expect(saved.body).not.toContain("secret-password");
    expect(saved.body).not.toContain("password");

    const listed = await app.inject({
      method: "GET",
      url: "/api/credentials",
    });
    expect(listed.json().data.items[0].username).toBe("alice");
    expect(listed.body).not.toContain("secret-password");

    const resolved = await post("/api/credentials/resolve", {
      username: "alice",
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json()).toEqual({
      success: true,
      data: { username: "alice", password: "secret-password" },
    });

    const removed = await post("/api/credentials/remove", {
      username: "alice",
    });
    expect(removed.json().data.items).toEqual([]);

    await post("/api/credentials", { username: "bob", password: "b" });
    const cleared = await post("/api/credentials/clear", {});
    expect(cleared.json()).toEqual({
      success: true,
      data: { cleared: true },
    });
    const afterClear = await app.inject({
      method: "GET",
      url: "/api/credentials",
    });
    expect(afterClear.json().data.items).toEqual([]);
  });

  it("resolve 不存在的账号返回 404 可读错误", async () => {
    const response = await post("/api/credentials/resolve", {
      username: "missing",
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      success: false,
      error: "未保存该账号",
    });
  });

  it("空用户名返回 422，纯空白用户名返回 400", async () => {
    const empty = await post("/api/credentials", {
      username: "",
      password: "p",
    });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().success).toBe(false);

    const blank = await post("/api/credentials", {
      username: "   ",
      password: "p",
    });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toEqual({
      success: false,
      error: "用户名不能为空",
    });
  });

  it("非回环地址访问所有端点均返回 403", async () => {
    const remoteAddress = "192.168.1.50";
    const requests = [
      app.inject({
        method: "GET",
        url: "/api/credentials",
        remoteAddress,
      }),
      post("/api/credentials", { username: "a", password: "b" }, remoteAddress),
      post("/api/credentials/resolve", { username: "a" }, remoteAddress),
      post("/api/credentials/remove", { username: "a" }, remoteAddress),
      post("/api/credentials/clear", {}, remoteAddress),
    ];

    for (const response of await Promise.all(requests)) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        success: false,
        error: "该接口仅允许本机访问",
      });
    }
  });

  it("IPv6 回环与 IPv4-mapped 回环可访问", async () => {
    for (const remoteAddress of ["::1", "::ffff:127.0.0.1"]) {
      const response = await app.inject({
        method: "GET",
        url: "/api/credentials",
        remoteAddress,
      });
      expect(response.statusCode).toBe(200);
    }
  });
});
