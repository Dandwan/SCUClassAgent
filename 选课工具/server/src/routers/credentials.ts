/**
 * 本地凭据路由（任务 013 s1）。
 *
 * 挂载在 `/api` 前缀下，统一返回 `{ success, data, error }`：
 *
 * - `GET /credentials` → `{ items: [{ username, lastUsedAt }] }`；
 * - `POST /credentials` `{ username, password }` → 保存并返回最新列表；
 * - `POST /credentials/resolve` `{ username }` → `{ username, password }`，
 *   不存在返回 404；这是唯一可能返回明文密码的响应；
 * - `POST /credentials/remove` `{ username }` → 返回剩余列表；
 * - `POST /credentials/clear` → `{ cleared: true }`。
 *
 * 所有端点只允许回环地址访问（基于 socket `request.ip`，不信任可伪造头）；
 * 列表、保存、删除、清空响应与日志绝不出现密码或密文。
 */

import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { isAppError, AppError } from "../lib/errors.js";
import { assertLoopbackAddress } from "../lib/loopback.js";
import {
  credentialStore,
  CredentialStore,
  type CredentialMeta,
} from "../credentials/store.js";

const saveSchema = z.object({
  username: z.string().min(1, "用户名不能为空"),
  password: z.string(),
});

const usernameSchema = z.object({
  username: z.string().min(1, "用户名不能为空"),
});

export interface CredentialsRoutesOptions {
  /** 测试可注入独立存储（临时文件与主密钥）。 */
  store?: CredentialStore;
}

function ok<T>(data: T): { success: true; data: T } {
  return { success: true, data };
}

function listData(items: CredentialMeta[]): {
  items: CredentialMeta[];
} {
  return { items };
}

export const credentialsRoutes: FastifyPluginAsync<
  CredentialsRoutesOptions
> = async (app, options) => {
  const store = options.store ?? credentialStore;

  // 插件级 hook：只作用于本插件的凭据路由。
  app.addHook("onRequest", async (request) => {
    assertLoopbackAddress(request.ip);
  });

  app.get("/credentials", async () => {
    return ok(listData(await store.listCredentialMetas()));
  });

  app.post("/credentials", async (request) => {
    const body = saveSchema.parse(request.body ?? {});
    const items = await store.saveCredential(body.username, body.password);
    return ok(listData(items));
  });

  app.post("/credentials/resolve", async (request, reply) => {
    const body = usernameSchema.parse(request.body ?? {});
    let password: string | null;
    try {
      password = await store.resolveCredential(body.username);
    } catch (error) {
      if (isAppError(error)) {
        throw error;
      }
      // 不记录密文或明文；只说明解密失败。
      request.log.error({ err: error }, "credential resolve failed");
      throw new AppError(
        "无法读取已保存的密码，请重新保存该账号",
        { statusCode: 500, expose: true },
      );
    }
    if (password === null) {
      return reply.code(404).send({
        success: false,
        error: "未保存该账号",
      });
    }
    return ok({ username: body.username.trim(), password });
  });

  app.post("/credentials/remove", async (request) => {
    const body = usernameSchema.parse(request.body ?? {});
    const items = await store.removeCredential(body.username);
    return ok(listData(items));
  });

  app.post("/credentials/clear", async () => {
    await store.clearCredentials();
    return ok({ cleared: true });
  });
};
