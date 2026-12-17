import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CredentialStore } from "../src/credentials/store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

async function setup(now?: () => number) {
  const dir = await mkdtemp(join(tmpdir(), "scu-credentials-"));
  tempDirs.push(dir);
  const filePath = join(dir, "credentials.json");
  const keyPath = join(dir, "ai_master.key");
  const store = new CredentialStore({
    filePath,
    keyPath,
    now,
    logger: { warn: () => undefined },
  });
  return { dir, filePath, keyPath, store };
}

describe("CredentialStore", () => {
  it("密码只以 Fernet 密文落盘，列表不返回密码或密文", async () => {
    const { filePath, store } = await setup();
    const password = "my-secret-password-密码";

    const metas = await store.saveCredential("alice", password);
    expect(metas).toEqual([
      { username: "alice", lastUsedAt: expect.any(String) },
    ]);
    expect(JSON.stringify(metas)).not.toContain(password);

    const raw = await readFile(filePath, "utf8");
    expect(raw).not.toContain(password);
    const parsed = JSON.parse(raw);
    expect(parsed.version).toBe(1);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].username).toBe("alice");
    expect(typeof parsed.items[0].password).toBe("string");
    expect(parsed.items[0].password).not.toBe(password);

    expect(await store.listCredentialMetas()).toEqual(metas);
  });

  it("resolve 返回解密后的密码并更新最近使用时间", async () => {
    let tick = 1_000;
    const { store } = await setup(() => tick);
    await store.saveCredential("alice", "password-1");
    const first = await store.listCredentialMetas();

    tick = 2_000;
    const password = await store.resolveCredential("alice");
    expect(password).toBe("password-1");

    const second = await store.listCredentialMetas();
    expect(second[0]?.lastUsedAt > first[0]!.lastUsedAt).toBe(true);
    expect(await store.resolveCredential("missing")).toBeNull();
  });

  it("同一用户名去重，lastUsedAt 单调递增并降序排列", async () => {
    let tick = 5_000;
    const { store } = await setup(() => tick);

    await store.saveCredential("alice", "a1");
    await store.saveCredential("bob", "b1");
    let metas = await store.listCredentialMetas();
    expect(metas.map((item) => item.username)).toEqual(["bob", "alice"]);

    // 同一毫秒再次保存，时间仍必须严格递增并置顶。
    await store.saveCredential("alice", "a2");
    metas = await store.listCredentialMetas();
    expect(metas.map((item) => item.username)).toEqual(["alice", "bob"]);
    expect(metas).toHaveLength(2);
    expect(Date.parse(metas[0]!.lastUsedAt)).toBeGreaterThan(
      Date.parse(metas[1]!.lastUsedAt),
    );
    expect(await store.resolveCredential("alice")).toBe("a2");
  });

  it("用户名 trim 后为空时拒绝", async () => {
    const { store } = await setup();
    await expect(store.saveCredential("   ", "p")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(store.resolveCredential("")).rejects.toMatchObject({
      statusCode: 400,
    });

    const metas = await store.saveCredential("  alice  ", "p");
    expect(metas[0]?.username).toBe("alice");
  });

  it("损坏 JSON 隔离为 .corrupt-<ts> 后从空列表恢复", async () => {
    const { dir, filePath, store } = await setup();
    await writeFile(filePath, "{not-json", "utf8");

    expect(await store.listCredentialMetas()).toEqual([]);
    const files = await readdir(dir);
    const quarantined = files.filter((name) =>
      name.startsWith("credentials.json.corrupt-"),
    );
    expect(quarantined).toHaveLength(1);

    await store.saveCredential("alice", "p");
    expect((await store.listCredentialMetas())[0]?.username).toBe("alice");
  });

  it("文件 0600、目录 0700", async () => {
    if (process.platform === "win32") {
      return;
    }
    const { dir, filePath, store } = await setup();
    await store.saveCredential("alice", "p");

    const fileInfo = await stat(filePath);
    const dirInfo = await stat(dir);
    expect(fileInfo.mode & 0o777).toBe(0o600);
    expect(dirInfo.mode & 0o777).toBe(0o700);
  });

  it("clear 清空全部账号但保留空结构", async () => {
    const { filePath, store } = await setup();
    await store.saveCredential("alice", "a");
    await store.saveCredential("bob", "b");

    await store.clearCredentials();
    expect(await store.listCredentialMetas()).toEqual([]);

    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    expect(parsed).toEqual({ version: 1, items: [] });
  });
});
