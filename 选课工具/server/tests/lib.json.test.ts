import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readJsonFile,
  readJsonFileOr,
  removeFileIfExists,
  writeFileAtomic,
  writeJsonFileAtomic,
} from "../src/lib/json.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "scu-server-json-"));
  tempDirs.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("原子 JSON 读写", () => {
  it("写入 JSON 后可读回，默认权限 0600、目录 0700", async () => {
    const directory = await makeTempDir();
    const nested = join(directory, "nested");
    const file = join(nested, "data.json");

    await writeJsonFileAtomic(file, { name: "课表", list: [1, 2] });

    expect(await readJsonFile(file)).toEqual({
      name: "课表",
      list: [1, 2],
    });
    const raw = await readFile(file, "utf8");
    expect(raw).toBe(JSON.stringify({ name: "课表", list: [1, 2] }, null, 2));

    const fileMode = (await stat(file)).mode & 0o777;
    expect(fileMode).toBe(0o600);
    const dirMode = (await stat(nested)).mode & 0o777;
    expect(dirMode).toBe(0o700);
  });

  it("覆盖写入后不残留临时文件", async () => {
    const directory = await makeTempDir();
    const file = join(directory, "state.json");

    await writeJsonFileAtomic(file, { version: 1 });
    await writeJsonFileAtomic(file, { version: 2 });

    expect(await readJsonFile(file)).toEqual({ version: 2 });
    const entries = await readdir(directory);
    expect(entries).toEqual(["state.json"]);
  });

  it("文件不存在返回 null，非法 JSON 抛出解析错误", async () => {
    const directory = await makeTempDir();
    const file = join(directory, "missing.json");

    expect(await readJsonFile(file)).toBeNull();

    const invalid = join(directory, "invalid.json");
    await writeFileAtomic(invalid, "{not-json");
    await expect(readJsonFile(invalid)).rejects.toBeInstanceOf(SyntaxError);
  });

  it("readJsonFileOr 在缺失或非法时返回 fallback", async () => {
    const directory = await makeTempDir();
    const invalid = join(directory, "invalid.json");
    await writeFileAtomic(invalid, "oops");

    expect(await readJsonFileOr(join(directory, "none.json"), { ok: true }))
      .toEqual({ ok: true });
    expect(await readJsonFileOr(invalid, { ok: false })).toEqual({
      ok: false,
    });
  });

  it("removeFileIfExists 忽略不存在的文件", async () => {
    const directory = await makeTempDir();
    const file = join(directory, "remove.json");
    await writeJsonFileAtomic(file, { a: 1 });
    await removeFileIfExists(file);
    await expect(removeFileIfExists(file)).resolves.toBeUndefined();
    await expect(readJsonFile(file)).resolves.toBeNull();
  });

  it("writeJsonFileAtomic 支持末尾换行选项", async () => {
    const directory = await makeTempDir();
    const file = join(directory, "text.json");
    await writeJsonFileAtomic(
      file,
      { hello: "world" },
      { trailingNewline: true },
    );
    const raw = await readFile(file, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(JSON.parse(raw)).toEqual({ hello: "world" });
  });
});
