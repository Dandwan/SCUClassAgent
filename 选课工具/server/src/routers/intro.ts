/**
 * 启动状态路由（任务 011 s2）。
 *
 * `GET /api/intro/status` 按 client 标识在**进程内存**中原子记录本次是否首次
 * 访问：首次返回 `{show: true}` 并记录，之后同一进程内返回 `false`；后端重启
 * 后内存清空，恢复为首次。不写磁盘、不含任何敏感信息。
 */

import type { FastifyPluginAsync } from "fastify";

import { clientIdFromRequest } from "../lib/clientId.js";

export interface IntroRoutesOptions {
  /** 测试可注入独立的已访问集合；默认使用本插件实例内存。 */
  seen?: Set<string>;
}

function ok<T>(data: T): { success: true; data: T } {
  return { success: true, data };
}

export const introRoutes: FastifyPluginAsync<IntroRoutesOptions> = async (
  app,
  options,
) => {
  const seen = options.seen ?? new Set<string>();

  app.get("/intro/status", async (request, reply) => {
    const clientId = clientIdFromRequest(request, reply);
    // 检查与写入之间没有 await，Node 单线程下即原子操作。
    const show = !seen.has(clientId);
    if (show) {
      seen.add(clientId);
    }
    return ok({ show });
  });
};
