import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadSettings } from "../src/config.js";
import {
  JwSessionManager,
  sessionCookieFileName,
  type SessionRequestFn,
} from "../src/proxy/session.js";
import { createMockRequestFn } from "./proxy.helpers.js";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-session-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function makeManager(
  overrides: {
    requestFn?: SessionRequestFn;
    now?: () => number;
  } = {},
): JwSessionManager {
  return new JwSessionManager({
    cookieDir: tempDir,
    config: loadSettings({}),
    baseUrl: "http://zhjw.scu.edu.cn",
    ...overrides,
  });
}

function sessionCookieRecord(name = "JSESSIONID", value = "abc") {
  return {
    name,
    value,
    domain: "zhjw.scu.edu.cn",
    hostOnly: true,
    path: "/",
    expires: null,
    secure: false,
    httpOnly: true,
  };
}

async function writeSessionFile(
  sessionId: string,
  records: unknown[],
): Promise<string> {
  const path = join(tempDir, sessionCookieFileName(sessionId));
  await writeFile(path, JSON.stringify(records), "utf8");
  return path;
}

describe("JwSessionManager", () => {
  it("会话 cookie 文件名为 sha256(session_id)[:32].json", () => {
    const manager = makeManager();
    expect(manager.cookiePath("session-1")).toBe(
      join(tempDir, sessionCookieFileName("session-1")),
    );
    expect(sessionCookieFileName("session-1")).toMatch(
      /^[0-9a-f]{32}\.json$/,
    );
  });

  it("加载 session 专属 JSON cookie", async () => {
    const manager = makeManager();
    await writeSessionFile("s1", [sessionCookieRecord()]);

    const client = await manager.getOrCreate("s1");
    expect(client.jar.has("JSESSIONID")).toBe(true);
    expect(client.jar.getCookieHeader("http://zhjw.scu.edu.cn/student")).toBe(
      "JSESSIONID=abc",
    );
  });

  it("saveCookies 原子写入 0600 文件与 0700 目录", async () => {
    const manager = makeManager();
    const client = await manager.getOrCreate("s1");
    client.jar.setCookie(
      "JSESSIONID=xyz; Domain=zhjw.scu.edu.cn; Path=/",
      "http://zhjw.scu.edu.cn/",
    );
    await manager.saveCookies("s1");

    const path = manager.cookiePath("s1");
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as Array<{ name: string; value: string }>;
    expect(parsed[0]).toMatchObject({ name: "JSESSIONID", value: "xyz" });

    const fileInfo = await stat(path);
    expect(fileInfo.mode & 0o777).toBe(0o600);
    const dirInfo = await stat(tempDir);
    expect(dirInfo.mode & 0o777).toBe(0o700);
  });

  it("JSON cookie 可在新 manager 中往返", async () => {
    const first = makeManager();
    const client = await first.getOrCreate("s1");
    client.jar.setCookie(
      "JSESSIONID=roundtrip; Domain=zhjw.scu.edu.cn; Path=/",
      "http://zhjw.scu.edu.cn/",
    );
    await first.saveCookies("s1");

    const second = makeManager();
    const restored = await second.getOrCreate("s1");
    expect(restored.jar.getCookieHeader("http://zhjw.scu.edu.cn/")).toBe(
      "JSESSIONID=roundtrip",
    );
  });

  it("损坏的 session JSON 被删除并回退空会话", async () => {
    const manager = makeManager();
    const path = join(tempDir, sessionCookieFileName("bad"));
    await writeFile(path, "not-json", "utf8");

    await manager.getOrCreate("bad");
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("旧 .pkl 文件被忽略且不删除", async () => {
    const manager = makeManager();
    const pkl = join(tempDir, "legacy.pkl");
    await writeFile(pkl, "pickle-data", "utf8");

    expect(await manager.findLatestCookieFile()).toBeNull();
    expect(await manager.validateOnStartup()).toBe(false);
    await manager.deleteAllCookies();
    const info = await stat(pkl);
    expect(info.size).toBe(Buffer.byteLength("pickle-data"));
  });

  it("启动时加载最新 JSON 并远程校验 200", async () => {
    const calls: string[] = [];
    const requestFn = createMockRequestFn((url) => {
      calls.push(url);
      if (url.includes("thisSemesterCurriculum/callback")) {
        return { statusCode: 200, body: Buffer.from("[]") };
      }
      return { statusCode: 404 };
    });
    const manager = makeManager({ requestFn });
    await writeSessionFile("s1", [sessionCookieRecord()]);

    expect(await manager.validateOnStartup()).toBe(true);
    expect(calls[0]).toContain("planCode=");
    expect(manager.startupCookieValidated).toBe(true);

    const client = await manager.getOrCreate("new-session");
    expect(client.jar.has("JSESSIONID")).toBe(true);
    expect(await manager.isLoggedIn("new-session")).toBe(true);
  });

  it("启动校验非 200 时判定为未登录", async () => {
    const manager = makeManager({
      requestFn: createMockRequestFn(() => ({ statusCode: 302 })),
    });
    await writeSessionFile("s1", [sessionCookieRecord()]);

    expect(await manager.validateOnStartup()).toBe(false);
    const client = await manager.getOrCreate("s2");
    expect(client.jar.size).toBe(0);
    expect(await manager.isLoggedIn("s2")).toBe(false);
  });

  it("闲置超时清理会话与 cookie 文件", async () => {
    let now = 1_000_000;
    const manager = makeManager({ now: () => now });
    const path = await writeSessionFile("s1", [sessionCookieRecord()]);

    await manager.getOrCreate("s1");
    expect(manager.sessionCount).toBe(1);

    now += 31 * 60 * 1000; // 默认闲置 30 分钟
    await manager.cleanupExpired();

    expect(manager.sessionCount).toBe(0);
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("getOrCreate 时会顺带清理闲置会话", async () => {
    let now = 1_000_000;
    const manager = makeManager({ now: () => now });
    await manager.getOrCreate("old");
    now += 31 * 60 * 1000;
    await manager.getOrCreate("new");
    expect(manager.sessionCount).toBe(1);
  });

  it("destroy 删除会话 cookie 文件", async () => {
    const manager = makeManager();
    const path = await writeSessionFile("s1", [sessionCookieRecord()]);
    await manager.getOrCreate("s1");

    await manager.destroy("s1");
    expect(manager.sessionCount).toBe(0);
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
