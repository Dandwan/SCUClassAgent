import { describe, expect, it } from "vitest";

import { createBaseApp } from "../src/app.js";
import { AppError } from "../src/lib/errors.js";

describe("createBaseApp", () => {
  it("提供 GET /api/health", async () => {
    const app = createBaseApp({ cookieSecret: "test-secret" });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/health",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });

  it("未知 API 返回 JSON 404", async () => {
    const app = createBaseApp({ cookieSecret: "test-secret" });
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
    } finally {
      await app.close();
    }
  });

  it("AppError 转换为统一错误响应", async () => {
    const app = createBaseApp({ cookieSecret: "test-secret" });
    app.get("/api/boom", async () => {
      throw new AppError("坏请求", { statusCode: 400 });
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/boom",
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        success: false,
        error: "坏请求",
      });
    } finally {
      await app.close();
    }
  });

  it("5xx AppError 不泄露内部消息", async () => {
    const app = createBaseApp({ cookieSecret: "test-secret" });
    app.get("/api/fail", async () => {
      throw new AppError("内部数据库连接串", { statusCode: 500 });
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/fail",
      });
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({
        success: false,
        error: "服务器内部错误",
      });
    } finally {
      await app.close();
    }
  });
});
