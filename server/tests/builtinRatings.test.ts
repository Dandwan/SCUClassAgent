import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  autoImportBuiltinRatings,
  builtinRatingsMarkerPath,
  readBuiltinRatingsMarker,
} from "../src/builtinRatings.js";
import { RatingsStore } from "../src/ratings/store.js";

let tempDir: string;
let dataDir: string;
let store: RatingsStore;
let zipPath: string;

function jsonl(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

function makeValidZip(): Uint8Array {
  const teachers = [
    {
      key: "张三|数学学院",
      name: "张三",
      college: "数学学院",
      course_ids: ["c1"],
      stats: { evaluation_count: 1, avg_rate: 5 },
      evaluation_ids: ["e1"],
    },
  ];
  const courses = [
    {
      key: "微积分(1)",
      display_name: "微积分（Ⅰ）",
      base_name: "微积分",
      course_ids: ["c1"],
      course_count: 1,
      teachers: [{ key: "张三|数学学院", name: "张三", college: "数学学院" }],
      stats: { evaluation_count: 1, avg_rate: 5 },
      evaluation_ids: ["e1"],
    },
  ];
  const evaluations = [
    {
      id: "e1",
      course_id: "c1",
      course_name: "微积分（Ⅰ）",
      course_name_norm: "微积分(1)",
      teacher_keys: ["张三|数学学院"],
      rate: 5,
      description: "讲得很好",
      joint_course: false,
    },
  ];
  const files: Record<string, string> = {
    "teachers.jsonl": jsonl(teachers),
    "courses.jsonl": jsonl(courses),
    "evaluations.jsonl": jsonl(evaluations),
  };
  const manifest = {
    schema_version: 1,
    generated_at: "2026-12-16T07:08:34",
    source: "测试数据",
    counts: { teachers: 1, courses: 1, evaluations: 1 },
    files: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        {
          rows: content.trimEnd().split("\n").length,
          sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        },
      ]),
    ),
  };
  return zipSync({
    "manifest.json": new TextEncoder().encode(JSON.stringify(manifest)),
    ...Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        new TextEncoder().encode(content),
      ]),
    ),
  });
}

async function writeMarker(value: unknown): Promise<void> {
  await writeFile(
    builtinRatingsMarkerPath(dataDir),
    JSON.stringify(value),
    "utf8",
  );
}

const silentLogger = { warn(): void {} };

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-builtin-ratings-"));
  dataDir = join(tempDir, "data-home");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(dataDir, { recursive: true });
  store = new RatingsStore({ baseDir: join(tempDir, "ratings"), logger: silentLogger });
  zipPath = join(tempDir, "builtin.zip");
  await writeFile(zipPath, makeValidZip());
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("内置评价库自动导入", () => {
  it("标记缺失时默认导入并写 done", async () => {
    const imported = await autoImportBuiltinRatings({
      zipPath,
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(imported).toBe(true);
    expect((await store.status()).data_present).toBe(true);
    expect(await readBuiltinRatingsMarker(dataDir)).toEqual({
      autoImport: true,
      done: true,
    });
  });

  it("安装器未勾选（autoImport=false）时不导入", async () => {
    await writeMarker({ autoImport: false });
    const imported = await autoImportBuiltinRatings({
      zipPath,
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(imported).toBe(false);
    expect((await store.status()).data_present).toBe(false);
    expect((await readBuiltinRatingsMarker(dataDir)).autoImport).toBe(false);
  });

  it("已完成则不重复导入，用户删除后也不恢复", async () => {
    await autoImportBuiltinRatings({ zipPath, dataDir, store, logger: silentLogger });
    await store.delete();
    expect((await store.status()).data_present).toBe(false);
    const again = await autoImportBuiltinRatings({
      zipPath,
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(again).toBe(false);
  });

  it("已有评价数据时不覆盖", async () => {
    await store.importZip(makeValidZip());
    const imported = await autoImportBuiltinRatings({
      zipPath,
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(imported).toBe(false);
    expect((await readBuiltinRatingsMarker(dataDir)).done).toBeUndefined();
  });

  it("zip 不存在或损坏时返回 false 且不抛错", async () => {
    const missing = await autoImportBuiltinRatings({
      zipPath: join(tempDir, "missing.zip"),
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(missing).toBe(false);

    await writeFile(join(tempDir, "bad.zip"), "not a zip", "utf8");
    const bad = await autoImportBuiltinRatings({
      zipPath: join(tempDir, "bad.zip"),
      dataDir,
      store,
      logger: silentLogger,
    });
    expect(bad).toBe(false);
    expect((await readBuiltinRatingsMarker(dataDir)).done).toBeUndefined();
  });
});
