import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import { introRoutes } from "../src/routers/intro.js";

const HEADERS_CLIENT = { "x-client-id": "client-intro-0001" };
const HEADERS_OTHER = { "x-client-id": "client-intro-0002" };

let app: FastifyInstance;

beforeEach(async () => {
  app = createBaseApp({ cookieSecret: "test-secret" });
  await app.register(introRoutes, { prefix: "/api" });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

async function status(headers: Record<string, string>) {
  return app.inject({ method: "GET", url: "/api/intro/status", headers });
}

describe("启动状态 API", () => {
  it("同一 client 同进程首次 true，之后 false", async () => {
    const first = await status(HEADERS_CLIENT);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ success: true, data: { show: true } });

    const second = await status(HEADERS_CLIENT);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ success: true, data: { show: false } });
  });

  it("不同 client 各自首次", async () => {
    expect((await status(HEADERS_CLIENT)).json().data.show).toBe(true);
    expect((await status(HEADERS_CLIENT)).json().data.show).toBe(false);
    expect((await status(HEADERS_OTHER)).json().data.show).toBe(true);
  });

  it("无 X-Client-Id 时回退会话 cookie 并保持稳定", async () => {
    const first = await status({});
    expect(first.json().data.show).toBe(true);
    const rawCookie = first.headers["set-cookie"];
    const cookieHeader = Array.isArray(rawCookie) ? rawCookie[0] : rawCookie;
    expect(cookieHeader).toMatch(/^sid=/);
    const sessionCookie = String(cookieHeader).split(";")[0]!;

    const second = await status({ cookie: sessionCookie });
    expect(second.json().data.show).toBe(false);
  });

  it("后端重启（新实例）恢复首次弹窗", async () => {
    expect((await status(HEADERS_CLIENT)).json().data.show).toBe(true);
    await app.close();

    app = createBaseApp({ cookieSecret: "test-secret" });
    await app.register(introRoutes, { prefix: "/api" });
    await app.ready();

    expect((await status(HEADERS_CLIENT)).json().data.show).toBe(true);
  });
});
