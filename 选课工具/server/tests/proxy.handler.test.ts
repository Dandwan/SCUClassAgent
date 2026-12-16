import { describe, expect, it } from "vitest";

import type { HttpRequestOptions } from "../src/lib/http.js";
import { forwardTransparent } from "../src/proxy/handler.js";
import { JwSessionClient } from "../src/proxy/session.js";
import { createMockRequestFn } from "./proxy.helpers.js";

const BASE = "http://zhjw.scu.edu.cn";

describe("forwardTransparent", () => {
  it("HTML 以 path 模式重写 URL", async () => {
    const calls: Array<{ url: string; options: HttpRequestOptions }> = [];
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn((url, options) => {
        calls.push({ url, options });
        return {
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: Buffer.from(
            '<a href="/student/x">课程</a>' +
              '<img src="https://ua.scu.edu.cn/logo.png">',
          ),
        };
      }),
    });

    const result = await forwardTransparent(client, {
      path: "/student/index",
      query: "a=1",
      method: "GET",
    });

    expect(calls[0]!.url).toBe(`${BASE}/student/index?a=1`);
    expect(result.statusCode).toBe(200);
    expect(result.contentType).toContain("text/html");
    expect(result.body).toContain('href="/student/x"');
    expect(result.body).toContain('src="/logo.png"');
    expect(calls[0]!.options.followRedirects).toBe(false);
  });

  it("非 HTML 资源原样透传（Buffer）", async () => {
    const payload = Buffer.from([0x00, 0x01, 0x02, 0xff]);
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn(() => ({
        statusCode: 200,
        headers: { "content-type": "image/png" },
        body: payload,
      })),
    });

    const result = await forwardTransparent(client, {
      path: "/images/logo.png",
    });

    expect(result.contentType).toBe("image/png");
    expect(Buffer.isBuffer(result.body)).toBe(true);
    expect(result.body).toEqual(payload);
  });

  it("透传 POST 方法与 Content-Type", async () => {
    const calls: Array<{ options: HttpRequestOptions }> = [];
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn((_url, options) => {
        calls.push({ options });
        return { statusCode: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("ok") };
      }),
    });

    await forwardTransparent(client, {
      path: "/api/x",
      method: "POST",
      body: Buffer.from("a=1"),
      contentType: "application/x-www-form-urlencoded",
    });

    expect(calls[0]!.options.method).toBe("POST");
    expect(calls[0]!.options.headers?.["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
  });

  it("上游异常映射为 502 可读错误", async () => {
    const client = new JwSessionClient({
      baseUrl: BASE,
      requestFn: createMockRequestFn(() => {
        throw new Error("socket hang up");
      }),
    });

    await expect(
      forwardTransparent(client, { path: "/x" }),
    ).rejects.toMatchObject({
      statusCode: 502,
      message: "代理请求失败",
    });
  });
});
