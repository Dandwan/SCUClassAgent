/**
 * 本机主密钥与 Fernet 加解密测试（任务 012 s7）。
 *
 * 移植 `backend/tests/test_ai_crypto.py` 全部用例，并新增：
 *
 * - Python `cryptography` 生成的密文 fixture 可被 TS 解密（Fernet 互操作）；
 * - 并发首次创建只生成一份密钥且内容稳定；
 * - 无填充 / 长度错误的密钥显式拒绝。
 *
 * 互操作说明：`tests/fixtures/ai/fernet.json` 由 conda `scu_class` 环境的
 * Python cryptography 50.0.2 在固定主密钥下生成（不含任何真实 API Key）。
 * 迁移期已用同一固定主密钥让本模块 `encryptSecret` 生成 token，并在 Python
 * 侧 `Fernet.decrypt` 成功解回原文；该 TS→Python 方向无法在 Python 删除后的
 * 持续测试中复现，因此这里只保留 Python→TS 的 fixture 断言。
 */

import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  decryptSecret,
  encryptSecret,
  ensureMasterKey,
  generateFernetKey,
  loadFernet,
  MasterKeyError,
  MasterKeyPermissionError,
  SecretDecryptError,
} from "../src/ai/crypto.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "scu-server-ai-crypto-"));
  tempDirs.push(directory);
  return directory;
}

interface CryptoFixture {
  root: string;
  keyPath: string;
}

async function makeFixture(): Promise<CryptoFixture> {
  const base = await makeTempDir();
  const root = join(base, "ai");
  await mkdir(root, { recursive: true, mode: 0o700 });
  return { root, keyPath: join(root, "ai_master.key") };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("主密钥文件", () => {
  it("首次使用自动生成安全权限的密钥文件", async () => {
    const { root, keyPath } = await makeFixture();
    expect(await exists(keyPath)).toBe(false);

    await ensureMasterKey(keyPath);

    expect(await exists(keyPath)).toBe(true);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
    expect((await readFile(keyPath)).toString("ascii").trim()).not.toBe("");
  });

  it("重复调用幂等，不改写密钥内容", async () => {
    const { keyPath } = await makeFixture();
    const first = await ensureMasterKey(keyPath);
    const content = await readFile(first);
    const second = await ensureMasterKey(keyPath);
    expect(second).toBe(first);
    expect(await readFile(second)).toEqual(content);
  });

  it("权限过宽时拒绝使用", async () => {
    const { keyPath } = await makeFixture();
    await ensureMasterKey(keyPath);
    await chmod(keyPath, 0o644);
    await expect(encryptSecret("secret-value", keyPath)).rejects.toBeInstanceOf(
      MasterKeyPermissionError,
    );
  });

  it("密钥内容非法时显式报错", async () => {
    const { keyPath } = await makeFixture();
    await writeFile(keyPath, "not-a-valid-fernet-key", { mode: 0o600 });
    await chmod(keyPath, 0o600);
    await expect(encryptSecret("secret-value", keyPath)).rejects.toBeInstanceOf(
      MasterKeyError,
    );
  });

  it("空密钥文件被拒绝", async () => {
    const { keyPath } = await makeFixture();
    await writeFile(keyPath, "", { mode: 0o600 });
    await chmod(keyPath, 0o600);
    await expect(loadFernet(keyPath)).rejects.toBeInstanceOf(MasterKeyError);
  });

  it("长度不是 32 字节的合法 base64 密钥被拒绝", async () => {
    const { keyPath } = await makeFixture();
    const shortKey = Buffer.alloc(16, 1).toString("base64url");
    await writeFile(keyPath, `${shortKey}==`, { mode: 0o600 });
    await chmod(keyPath, 0o600);
    await expect(loadFernet(keyPath)).rejects.toBeInstanceOf(MasterKeyError);
  });

  it("缺失填充的密钥被拒绝（与 Python Fernet 一致）", async () => {
    const { keyPath } = await makeFixture();
    const key = generateFernetKey();
    await writeFile(keyPath, key.replace(/=+$/, ""), { mode: 0o600 });
    await chmod(keyPath, 0o600);
    await expect(loadFernet(keyPath)).rejects.toBeInstanceOf(MasterKeyError);
  });

  it("并发首次创建只生成一份密钥", async () => {
    const { keyPath } = await makeFixture();
    await Promise.all(
      Array.from({ length: 16 }, () => ensureMasterKey(keyPath)),
    );
    const first = await readFile(keyPath);
    await Promise.all(
      Array.from({ length: 16 }, () => ensureMasterKey(keyPath)),
    );
    expect(await readFile(keyPath)).toEqual(first);
    expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
  });
});

describe("Fernet 加解密", () => {
  it("加解密往返，token 不含明文", async () => {
    const { keyPath } = await makeFixture();
    const secret = "unit-test-api-key-abc123";
    const token = await encryptSecret(secret, keyPath);
    expect(typeof token).toBe("string");
    expect(token).not.toBe(secret);
    expect(token).not.toContain(secret);
    expect(await decryptSecret(token, keyPath)).toBe(secret);
  });

  it("空字符串可往返", async () => {
    const { keyPath } = await makeFixture();
    expect(await decryptSecret(await encryptSecret("", keyPath), keyPath)).toBe(
      "",
    );
  });

  it("使用其他主密钥解密失败", async () => {
    const { keyPath } = await makeFixture();
    const token = await encryptSecret("unit-test-api-key", keyPath);
    const otherBase = await makeTempDir();
    const otherKey = join(otherBase, "other", "ai_master.key");
    await ensureMasterKey(otherKey);
    await expect(decryptSecret(token, otherKey)).rejects.toBeInstanceOf(
      SecretDecryptError,
    );
  });

  it("畸形密文解密失败", async () => {
    const { keyPath } = await makeFixture();
    await expect(decryptSecret("not-a-token", keyPath)).rejects.toBeInstanceOf(
      SecretDecryptError,
    );
  });

  it("token 使用带填充的 base64url（与 Python 输出格式一致）", async () => {
    const { keyPath } = await makeFixture();
    const token = await encryptSecret("padding-check", keyPath);
    expect(token).toMatch(/^[A-Za-z0-9_-]+=*$/);
    expect(token.length % 4).toBe(0);
  });

  it("可解密 Python cryptography 生成的密文 fixture", async () => {
    const fixturePath = join(
      import.meta.dirname,
      "fixtures",
      "ai",
      "fernet.json",
    );
    const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as {
      key: string;
      token: string;
      plaintext: string;
    };
    const { keyPath } = await makeFixture();
    await writeFile(keyPath, fixture.key, { mode: 0o600 });
    await chmod(keyPath, 0o600);

    expect(await decryptSecret(fixture.token, keyPath)).toBe(
      fixture.plaintext,
    );
  });
});
