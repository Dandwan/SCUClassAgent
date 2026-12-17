/**
 * 选课流程调试端点（对齐原 Python `routers/debug_select.py`）。
 *
 * `GET /debug/step-by-step` 逐步返回获取 token、fajhh、验证与提交的原始信息，
 * 仅供调试使用；不要求登录，缺失会话时创建并写入签名 cookie。
 * 行为保持与旧版一致（硬编码调试课程、返回裸 `{steps}` 结构）。
 */

import * as cheerio from "cheerio";
import type { FastifyPluginAsync } from "fastify";

import { settings } from "../config.js";
import { decodeBuffer } from "../lib/text.js";
import type { ScraperClient } from "../scraper/courses.js";
import { clientManager } from "../proxy/session.js";
import { ensureSessionId } from "./proxy.js";

export interface DebugSelectSessionManager {
  getOrCreate(sessionId: string): Promise<ScraperClient>;
}

export interface DebugSelectRoutesOptions {
  manager?: DebugSelectSessionManager;
  baseUrl?: string;
}

type Step = Record<string, unknown>;

function responseText(response: {
  body: Buffer;
  headers: Record<string, string>;
}): string {
  return decodeBuffer(response.body, response.headers["content-type"]);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const debugSelectRoutes: FastifyPluginAsync<DebugSelectRoutesOptions> =
  async (app, options) => {
    const manager = options.manager ?? clientManager;
    const baseUrl = options.baseUrl ?? settings.jwBaseUrl;

    app.get("/debug/step-by-step", async (request, reply) => {
      const sessionId = ensureSessionId(request, reply);
      const client = await manager.getOrCreate(sessionId);
      const steps: Step[] = [];

      // Step 1: 获取 tokenValue
      let token = "";
      try {
        const response = await client.fetch(
          `${baseUrl}/student/courseSelect/selectCourse/index`,
        );
        const text = responseText(response);
        const $ = cheerio.load(text);
        const value = $("#tokenValue").attr("value");
        token = value ? String(value) : "";
        const step: Step = {
          step: "1_fetch_token",
          status: response.statusCode,
          len: text.length,
          has_token: Boolean(token),
          url: response.url,
        };
        if (response.statusCode === 301 || response.statusCode === 302) {
          step.redirect = response.headers.location ?? "";
        }
        steps.push(step);
      } catch (error) {
        steps.push({ step: "1_fetch_token", error: String(error) });
        return { steps };
      }

      // Step 2: 获取 fajhh
      let fajhh = "";
      try {
        const response = await client.fetch(
          `${baseUrl}/student/courseSelect/freeCourse/index`,
        );
        const text = responseText(response);
        const $ = cheerio.load(text);
        const value = $('input[name="fajhh"]').attr("value");
        fajhh = value ? String(value) : "";
        const step: Step = {
          step: "2_fetch_fajhh",
          status: response.statusCode,
          len: text.length,
          fajhh,
          url: response.url,
        };
        if (response.statusCode === 301 || response.statusCode === 302) {
          step.redirect = response.headers.location ?? "";
        }
        steps.push(step);
      } catch (error) {
        steps.push({ step: "2_fetch_fajhh", error: String(error) });
        return { steps };
      }

      // Step 3: checkInputCodeAndSubmit
      const formData = new URLSearchParams({
        dealType: "5",
        kcIds: "304065010_01",
        kcms: "",
        fajhh,
        fj: "",
        sj: "0_0",
      });
      const checkBody = `${formData.toString()}&inputCode=&tokenValue=${token}`;

      let result: unknown = null;
      try {
        const response = await client.fetch(
          `${baseUrl}/student/courseSelect/selectCourse/checkInputCodeAndSubmit`,
          {
            method: "POST",
            body: checkBody,
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
              Accept: "application/json, text/javascript, */*; q=0.01",
              Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
            },
          },
        );
        const text = responseText(response);
        try {
          result = JSON.parse(text);
        } catch {
          result = { raw: text.slice(0, 200), status: response.statusCode };
        }
        steps.push({
          step: "3_check",
          status: response.statusCode,
          result,
        });
      } catch (error) {
        steps.push({ step: "3_check", error: String(error) });
        return { steps };
      }

      // Step 4: waitingfor（仅当验证返回 ok）
      const record = asRecord(result);
      const status = record ? String(record.result ?? "") : "";
      if (status === "ok") {
        try {
          const response = await client.fetch(
            `${baseUrl}/student/courseSelect/selectCourses/waitingfor`,
            {
              method: "POST",
              body: formData.toString(),
              headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "X-Requested-With": "XMLHttpRequest",
                Accept: "application/json, text/javascript, */*; q=0.01",
                Referer: `${baseUrl}/student/courseSelect/selectCourse/index`,
              },
            },
          );
          const contentType = response.headers["content-type"] ?? "";
          const info: Step = {
            status: response.statusCode,
            type: contentType,
          };
          if (contentType.includes("json")) {
            const text = responseText(response);
            try {
              info.json = JSON.parse(text);
            } catch {
              info.text = text.slice(0, 300);
            }
          } else {
            const text = responseText(response);
            const $ = cheerio.load(text);
            let redisKey = "";
            $("script").each((_index, script) => {
              const match = /redisKey\s*=\s*"([^"]+)"/u.exec($(script).text());
              if (match) {
                redisKey = match[1] ?? "";
                return false;
              }
              return undefined;
            });
            if (redisKey) {
              info.redisKey = redisKey;
            } else {
              const body = ($("body").text() || $.root().text())
                .replace(/\s+/gu, " ")
                .trim();
              info.body_preview = body.slice(0, 200);
            }
          }
          steps.push({ step: "4_waitingfor", info });
        } catch (error) {
          steps.push({ step: "4_waitingfor", error: String(error) });
        }
      } else {
        steps.push({ step: "4_waitingfor", skipped: true });
      }

      return { steps };
    });
  };
