import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadSettings } from "../src/config.js";
import type { HttpRequestOptions } from "../src/lib/http.js";
import {
  hashJwPassword,
  md5WithVersion,
  proxyRoutes,
} from "../src/routers/proxy.js";
import { JwSessionManager } from "../src/proxy/session.js";
import {
  createMockRequestFn,
  sidCookieHeader,
  type MockHandler,
} from "./proxy.helpers.js";

const BASE = "http://zhjw.scu.edu.cn";

let tempDir: string;
let app: FastifyInstance;
let manager: JwSessionManager;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-proxy-router-"));
});

afterEach(async () => {
  await app?.close();
  await rm(tempDir, { recursive: true, force: true });
});

async function buildApp(handler: MockHandler): Promise<void> {
  manager = new JwSessionManager({
    cookieDir: tempDir,
    config: loadSettings({}),
    baseUrl: BASE,
    requestFn: createMockRequestFn(handler),
  });
  app = Fastify({ logger: false });
  await app.register(cookie, { secret: "test-secret" });
  await app.register(proxyRoutes, { prefix: "/api", manager });
  await app.ready();
}

/** 先访问 status 取得签名会话 cookie。 */
async function obtainSessionCookie(): Promise<string> {
  const response = await app.inject({
    method: "GET",
    url: "/api/proxy/status",
  });
  const cookieHeader = sidCookieHeader(response.headers);
  expect(cookieHeader).toMatch(/^sid=/);
  return cookieHeader;
}

describe("密码哈希（encodePass）", () => {
  it("md5WithVersion 的 v6 盐值", () => {
    expect(md5WithVersion("abc", "v6")).toBe(
      md5WithVersion("abc", "Urp602019"),
    );
  });

  it("已知向量", () => {
    expect(hashJwPassword("secret", "abc")).toBe(
      "5b09d4d63ff209a9a5e79c4e97fd51c5*01c0312242c186f4e07803e155518216",
    );
    expect(hashJwPassword("123456", "")).toBe(
      "ca1b3db944006232ca6c5f3e8137c271*14e1b600b1fd579f47433b88e8d85291",
    );
  });
});

describe("proxy 路由", () => {
  it("status 首次访问创建会话并返回未登录", async () => {
    await buildApp(() => ({ statusCode: 200 }));
    const response = await app.inject({
      method: "GET",
      url: "/api/proxy/status",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ logged_in: false });
    expect(sidCookieHeader(response.headers)).toMatch(/^sid=/);
  });

  it("login-html 返回重写后的 HTML", async () => {
    await buildApp(() => ({
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from('<html><body><a href="/student/login">登录</a></body></html>'),
    }));

    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "GET",
      url: "/api/proxy/login-html",
      headers: { cookie: sessionCookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().html).toContain("/api/proxy/content?url=");
  });

  it("login-html 上游失败返回 502", async () => {
    await buildApp(() => ({ statusCode: 500 }));
    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "GET",
      url: "/api/proxy/login-html",
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      success: false,
      error: "教务系统暂时无法访问",
    });
  });

  it("submit 对密码做双 MD5 哈希并判定登录成功", async () => {
    const calls: Array<{ url: string; options: HttpRequestOptions }> = [];
    await buildApp((url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/j_spring_security_check")) {
        return {
          statusCode: 302,
          headers: { location: "/student/index" },
          setCookie: ["JSESSIONID=abc; Path=/"],
        };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        body: Buffer.from("<div>选课系统</div>"),
      };
    });

    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "POST",
      url: "/api/proxy/submit",
      headers: { cookie: sessionCookie },
      payload: {
        username: "20230001",
        password: "secret",
        tokenValue: "abc",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });

    const form = new URLSearchParams(String(calls[0]!.options.body));
    expect(form.get("username")).toBe("20230001");
    expect(form.get("password")).toBe(hashJwPassword("secret", "abc"));
    expect(form.get("tokenValue")).toBe("abc");

    const status = await app.inject({
      method: "GET",
      url: "/api/proxy/status",
      headers: { cookie: sessionCookie },
    });
    expect(status.json()).toEqual({ logged_in: true });
  });

  it("submit 登录失败返回 success=false（HTTP 200）", async () => {
    await buildApp((url) => {
      if (url.endsWith("/j_spring_security_check")) {
        return {
          statusCode: 302,
          headers: { location: "/login?error=badCredentials" },
        };
      }
      return {
        statusCode: 200,
        headers: { "content-type": "text/html" },
        body: Buffer.from("登录失败"),
      };
    });

    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "POST",
      url: "/api/proxy/submit",
      headers: { cookie: sessionCookie },
      payload: { username: "u", password: "p" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      success: false,
      error: "登录失败，请检查用户名和密码",
    });
  });

  it("submit 缺少会话或空表单返回 400", async () => {
    await buildApp(() => ({ statusCode: 200 }));
    const noSession = await app.inject({
      method: "POST",
      url: "/api/proxy/submit",
      payload: { username: "u", password: "p" },
    });
    expect(noSession.statusCode).toBe(400);

    const sessionCookie = await obtainSessionCookie();
    const empty = await app.inject({
      method: "POST",
      url: "/api/proxy/submit",
      headers: { cookie: sessionCookie },
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toBe("表单数据为空");
  });

  it("submit 上游连接异常返回 502 可读错误", async () => {
    await buildApp(() => {
      throw new Error("connect ECONNREFUSED");
    });
    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "POST",
      url: "/api/proxy/submit",
      headers: { cookie: sessionCookie },
      payload: { username: "u", password: "p" },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe(
      "登录请求失败，教务系统暂时无法访问",
    );
  });

  it("content 校验域名与会话并按原 Content-Type 透传", async () => {
    await buildApp(() => ({
      statusCode: 200,
      headers: { "content-type": "text/css" },
      body: Buffer.from("body{color:red}"),
    }));

    // 无会话 → 401
    const noSession = await app.inject({
      method: "GET",
      url: "/api/proxy/content?url=http%3A%2F%2Fzhjw.scu.edu.cn%2Fa.css",
    });
    expect(noSession.statusCode).toBe(401);

    const sessionCookie = await obtainSessionCookie();

    const badDomain = await app.inject({
      method: "GET",
      url: "/api/proxy/content?url=http%3A%2F%2Fevil.com%2Fa.css",
      headers: { cookie: sessionCookie },
    });
    expect(badDomain.statusCode).toBe(400);

    const response = await app.inject({
      method: "GET",
      url: "/api/proxy/content?url=http%3A%2F%2Fzhjw.scu.edu.cn%2Fa.css",
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/css");
    expect(response.body).toBe("body{color:red}");
  });

  it("browse 将导航链接重写为 browse 前缀", async () => {
    await buildApp(() => ({
      statusCode: 200,
      headers: { "content-type": "text/html" },
      body: Buffer.from(
        '<a href="/student/x">课程</a><script src="/js/app.js"></script>',
      ),
    }));
    const sessionCookie = await obtainSessionCookie();
    const response = await app.inject({
      method: "GET",
      url: "/api/proxy/browse?url=http%3A%2F%2Fzhjw.scu.edu.cn%2Fstudent",
      headers: { cookie: sessionCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("/api/proxy/browse?url=");
    expect(response.body).toContain("/api/proxy/content?url=");
  });

  it("filter-options 解析下拉并缓存", async () => {
    let freeRequests = 0;
    const freeHtml = `
      <select id="kkxsh"><option value="101">艺术学院</option></select>
      <select id="kclbdm"><option value="1">校级公共课</option></select>
      <select id="kclbdm2"><option value="2">项目制课程</option></select>
      <select id="xqh"><option value="01">望江</option><option value="03">江安</option></select>
    `;
    await buildApp((url) => {
      if (url.includes("freeCourse/index")) {
        freeRequests += 1;
        return {
          statusCode: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from(freeHtml),
        };
      }
      return { statusCode: 404 };
    });

    const sessionCookie = await obtainSessionCookie();
    const first = await app.inject({
      method: "GET",
      url: "/api/proxy/filter-options",
      headers: { cookie: sessionCookie },
    });
    expect(first.statusCode).toBe(200);
    const body = first.json();
    expect(body.success).toBe(true);
    expect(body.data.departments).toEqual([
      { code: "101", name: "艺术学院" },
    ]);
    expect(body.data.categories).toEqual([{ code: "1", name: "校级公共课" }]);
    expect(body.data.campuses).toEqual([
      { code: "01", name: "望江" },
      { code: "03", name: "江安" },
    ]);

    const second = await app.inject({
      method: "GET",
      url: "/api/proxy/filter-options",
      headers: { cookie: sessionCookie },
    });
    expect(second.statusCode).toBe(200);
    expect(freeRequests).toBe(1);
  });
});
