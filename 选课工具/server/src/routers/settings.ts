/**
 * 应用设置路由（任务 012 s10）。
 *
 * - `GET /api/settings/network` 返回 `{ lanAccess: boolean }`；
 * - `PUT /api/settings/network` 接收 `{ lanAccess: boolean }`，在同一端口
 *   重绑 `0.0.0.0` ⇄ `127.0.0.1` 并持久化到 `APP_SETTINGS_FILE`，默认关闭。
 *
 * 返回结构与前端契约一致（裸对象，不套 `{success,data}`）；失败由统一错误
 * 处理器输出 `{success:false,error}` 与可读中文文案。
 */

import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import {
  NetworkSettingsController,
  NetworkSettingsStore,
  rebindListeningHost,
} from "../networkSettings.js";

const networkUpdateSchema = z.object({
  lanAccess: z.boolean(),
});

export interface SettingsRoutesOptions {
  controller?: NetworkSettingsController;
  store?: NetworkSettingsStore;
  /** 切换监听地址的重绑函数；缺省要求 `server` 同步注入。 */
  rebind?: (host: string) => Promise<void>;
  appSettingsFile?: string;
}

export const settingsRoutes: FastifyPluginAsync<SettingsRoutesOptions> = async (
  app,
  options,
) => {
  let controller = options.controller;
  if (!controller) {
    const store = options.store ?? new NetworkSettingsStore(options.appSettingsFile);
    const rebind =
      options.rebind ??
      ((host: string) => rebindListeningHost(app.server, host));
    controller = await NetworkSettingsController.create({ store, rebind });
  }
  const network = controller;

  app.get("/settings/network", async () => network.get());

  app.put("/settings/network", async (request) => {
    const body = networkUpdateSchema.parse(request.body ?? {});
    return network.setLanAccess(body.lanAccess);
  });
};
