import { describe, expect, it } from "vitest";

import {
  detectLoginSuccess,
  fetchAndRewrite,
  forwardRequest,
  TooManyRedirects,
} from "../src/proxy/forwarder.js";
import { JwSessionClient } from "../src/proxy/session.js";
import type { HttpRequestOptions } from "../src/lib/http.js";
import { createMockRequestFn, mockResponse } from "./proxy.helpers.js";

const BASE = "http://zhjw.scu.edu.cn";

describe("fetchAndRewrite", () => {
  it("重写 HTML 并返回响应", async () => {
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn(() => ({
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: Buffer.from('<a href="/student/x">课程</a>'),
      })),
    });

    const result = await fetchAndRewrite(client, `${BASE}/login`);
    expect(result.response.statusCode).toBe(200);
    expect(result.html).toContain("/api/proxy/content?url=");
  });

  it("上游 4xx/5xx 抛可读错误", async () => {
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn(() => ({ statusCode: 500 })),
    });

    await expect(fetchAndRewrite(client, `${BASE}/login`)).rejects.toThrow(
      "教务系统返回错误状态",
    );
  });
});

describe("forwardRequest", () => {
  it("跟随 302，并在后续请求携带 cookie", async () => {
    const calls: Array<{ url: string; options: HttpRequestOptions }> = [];
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn((url, options) => {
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
      }),
    });

    const result = await forwardRequest(client, {
      method: "POST",
      url: `${BASE}/j_spring_security_check`,
      data: { username: "u", password: "p" },
    });

    expect(result.status).toBe(200);
    expect(result.html).toContain("选课系统");
    expect(result.cookies).toEqual({});
    expect(calls).toHaveLength(2);
    expect(calls[0]!.options.method).toBe("POST");
    expect(String(calls[0]!.options.body)).toContain("username=u");
    expect(calls[0]!.options.headers?.["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    // 302 不把 POST 转成 GET（仅 303 转换），与旧版 forwarder 一致。
    expect(calls[1]!.options.method).toBe("POST");
    expect(String(calls[1]!.options.body)).toContain("username=u");
    expect(calls[1]!.options.headers?.cookie).toBe("JSESSIONID=abc");
    expect(client.jar.has("JSESSIONID")).toBe(true);
  });

  it("303 将后续请求转为 GET 并丢弃表单", async () => {
    const calls: Array<{ method?: string; body?: unknown }> = [];
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn((url, options) => {
        calls.push({ method: options.method, body: options.body });
        if (url.endsWith("/login")) {
          return { statusCode: 303, headers: { location: "/student" } };
        }
        return {
          statusCode: 200,
          headers: { "content-type": "text/html" },
          body: Buffer.from("ok"),
        };
      }),
    });

    await forwardRequest(client, {
      method: "POST",
      url: `${BASE}/login`,
      data: { a: "1" },
    });

    expect(calls[0]!.method).toBe("POST");
    expect(calls[1]!.method).toBe("GET");
    expect(calls[1]!.body).toBeUndefined();
  });

  it("302 保留 POST 方法与表单数据（与旧版一致）", async () => {
    const calls: Array<{ method?: string; body?: unknown }> = [];
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn((_url, options) => {
        calls.push({ method: options.method, body: options.body });
        return calls.length === 1
          ? { statusCode: 302, headers: { location: "/next" } }
          : {
              statusCode: 200,
              headers: { "content-type": "text/html" },
              body: Buffer.from("ok"),
            };
      }),
    });

    await forwardRequest(client, {
      method: "POST",
      url: `${BASE}/login`,
      data: { a: "1" },
    });

    expect(calls[0]!.method).toBe("POST");
    expect(calls[1]!.method).toBe("POST");
    expect(String(calls[1]!.body)).toBe("a=1");
  });

  it("超过最大重定向次数抛 TooManyRedirects", async () => {
    let count = 0;
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn(() => {
        count += 1;
        return { statusCode: 302, headers: { location: `/loop${count}` } };
      }),
    });

    await expect(
      forwardRequest(client, { method: "GET", url: `${BASE}/start` }),
    ).rejects.toBeInstanceOf(TooManyRedirects);
  });
});

describe("detectLoginSuccess", () => {
  it("明确的失败标记优先判定失败", () => {
    const response = mockResponse(
      "http://zhjw.scu.edu.cn/login?error=badCredentials",
      { body: Buffer.from("登录失败") },
    );
    expect(detectLoginSuccess(response, {})).toBe(false);
    expect(
      detectLoginSuccess(
        mockResponse("http://zhjw.scu.edu.cn/login", {
          body: Buffer.from('<input name="j_password">'),
        }),
        {},
      ),
    ).toBe(false);
    expect(
      detectLoginSuccess(
        mockResponse("http://zhjw.scu.edu.cn/j_spring_security_check"),
        {},
      ),
    ).toBe(false);
  });

  it("进入教务页面判定成功", () => {
    const response = mockResponse("http://zhjw.scu.edu.cn/student/index", {
      body: Buffer.from("<div>hello</div>"),
    });
    expect(detectLoginSuccess(response, {})).toBe(true);
  });

  it("session/token cookie 或正文关键词亦可判定成功", () => {
    const generic = mockResponse("http://example.com/landing", {
      body: Buffer.from("nothing"),
    });
    expect(detectLoginSuccess(generic, { MY_SESSION: "1" })).toBe(true);
    expect(
      detectLoginSuccess(
        mockResponse("http://example.com/landing", {
          body: Buffer.from("我的课表"),
        }),
        {},
      ),
    ).toBe(true);
  });
});
