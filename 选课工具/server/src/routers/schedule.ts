/**
 * 课表 API 路由（对齐原 Python `routers/schedule.py`）。
 *
 * `GET /schedule` 返回当前用户已有课表；未登录返回 401，
 * 上游失败返回 502 与可读中文文案。
 */

import type { FastifyPluginAsync } from "fastify";

import { settings } from "../config.js";
import { errorMessage } from "../lib/errors.js";
import type { ScraperClient } from "../scraper/courses.js";
import { fetchUserSchedule } from "../scraper/schedule.js";
import { clientManager } from "../proxy/session.js";
import { sessionIdFromRequest } from "./proxy.js";

export interface ScheduleSessionManager {
  isLoggedIn(sessionId: string): Promise<boolean>;
  getOrCreate(sessionId: string): Promise<ScraperClient>;
}

export interface ScheduleRoutesOptions {
  manager?: ScheduleSessionManager;
  baseUrl?: string;
}

export const scheduleRoutes: FastifyPluginAsync<ScheduleRoutesOptions> =
  async (app, options) => {
    const manager = options.manager ?? clientManager;
    const baseUrl = options.baseUrl ?? settings.jwBaseUrl;

    app.get("/schedule", async (request, reply) => {
      const sessionId = sessionIdFromRequest(request);
      if (!sessionId || !(await manager.isLoggedIn(sessionId))) {
        return reply.code(401).send({ success: false, error: "未登录" });
      }

      const client = await manager.getOrCreate(sessionId);
      try {
        const courses = await fetchUserSchedule(client, { baseUrl });
        return { success: true, data: courses };
      } catch (error) {
        request.log.error(
          { err: errorMessage(error) },
          "fetch schedule failed",
        );
        return reply.code(502).send({
          success: false,
          error: "课表数据获取失败，教务系统暂时无法访问",
        });
      }
    });
  };
