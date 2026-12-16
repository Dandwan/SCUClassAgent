import { createHash } from "node:crypto";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  loadFromDir,
  RatingsLoadError,
  readManifest,
  type JsonObject,
} from "../src/ratings/loader.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function jsonl(rows: unknown[]): string {
  return rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}

function dataset(): Record<string, string> {
  const teachers = [
    {
      key: "张三|数学学院",
      name: "张三",
      college: "数学学院",
      course_ids: ["c1"],
      stats: { evaluation_count: 1, avg_rate: 5.0 },
      evaluation_ids: ["e1"],
    },
    {
      key: "李四|数学学院",
      name: "李四",
      college: "数学学院",
      course_ids: ["c2"],
      stats: { evaluation_count: 1, avg_rate: 3.0 },
      evaluation_ids: ["e2"],
    },
  ];
  const courses = [
    {
      key: "微积分(1)",
      display_name: "微积分（Ⅰ）",
      base_name: "微积分",
      course_ids: ["c1"],
      course_count: 1,
      teachers: [
        { key: "张三|数学学院", name: "张三", college: "数学学院" },
      ],
      stats: { evaluation_count: 1, avg_rate: 5.0 },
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
      rate: 5.0,
      description: "讲得很好",
      joint_course: false,
    },
    {
      id: "e2",
      course_id: "c2",
      course_name: "线性代数",
      course_name_norm: "线性代数",
      teacher_keys: ["张三|数学学院", "李四|数学学院"],
      rate: 3.0,
      description: "一般",
      joint_course: true,
    },
  ];
  return {
    "teachers.jsonl": jsonl(teachers),
    "courses.jsonl": jsonl(courses),
    "evaluations.jsonl": jsonl(evaluations),
  };
}

interface ManifestOptions {
  counts?: Record<string, number>;
  schemaVersion?: number;
  rowsOverride?: Record<string, number>;
}

function manifestFor(
  files: Record<string, string>,
  options: ManifestOptions = {},
): JsonObject {
  const rowsOverride = options.rowsOverride ?? {};
  const counts = options.counts ?? {
    teachers: 2,
    courses: 1,
    evaluations: 2,
  };
  const filesMeta: Record<string, { rows: number; sha256: string }> = {};
  for (const [name, content] of Object.entries(files)) {
    const rows = content
      .split(/\r\n|\r|\n/)
      .filter((line) => line.trim() !== "").length;
    filesMeta[name] = {
      rows: rowsOverride[name] ?? rows,
      sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    };
  }
  return {
    schema_version: options.schemaVersion ?? 1,
    generated_at: "2026-12-16T07:08:34",
    source: "测试数据",
    counts,
    files: filesMeta,
  };
}

async function makeDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "scu-ratings-loader-"));
  tempDirs.push(directory);
  return directory;
}

async function writeDataset(
  files: Record<string, string> = dataset(),
  manifest: JsonObject = manifestFor(files),
): Promise<string> {
  const directory = await makeDir();
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(manifest),
    "utf8",
  );
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content, "utf8");
  }
  return directory;
}

describe("loadFromDir 成功加载", () => {
  it("读取 manifest 并建立索引", async () => {
    const directory = await writeDataset();
    const data = await loadFromDir(directory);

    expect(data.schema_version).toBe(1);
    expect(data.generated_at).toBe("2026-12-16T07:08:34");
    expect(data.source).toBe("测试数据");
    expect(data.counts).toEqual({
      teachers: 2,
      courses: 1,
      evaluations: 2,
    });

    expect(data.teachers_by_key.has("张三|数学学院")).toBe(true);
    expect(data.teachers_by_name.get("张三")).toHaveLength(1);
    expect(data.teachers_by_name.get("李四")).toHaveLength(1);
    expect(data.courses_by_key.has("微积分(1)")).toBe(true);

    expect(data.evals_by_id.size).toBe(2);
    expect(data.evals_by_teacher_key.get("张三|数学学院")).toHaveLength(2);
    expect(data.evals_by_teacher_key.get("李四|数学学院")).toHaveLength(1);
    expect(data.evals_by_course_key.get("微积分(1)")).toHaveLength(1);
  });

  it("readManifest 返回有效 manifest", async () => {
    const directory = await writeDataset();
    const manifest = await readManifest(directory);
    expect(manifest.schema_version).toBe(1);
  });
});

describe("loadFromDir 失败", () => {
  it("缺少数据文件", async () => {
    const directory = await writeDataset();
    await unlink(join(directory, "courses.jsonl"));
    await expect(loadFromDir(directory)).rejects.toBeInstanceOf(
      RatingsLoadError,
    );
  });

  it("sha256 不一致", async () => {
    const directory = await writeDataset();
    const path = join(directory, "teachers.jsonl");
    await writeFile(path, `${jsonl([])}\n`, "utf8");
    await expect(loadFromDir(directory)).rejects.toThrow(/sha256/);
  });

  it("行数与 manifest 不一致", async () => {
    const files = dataset();
    const manifest = manifestFor(files, {
      rowsOverride: { "teachers.jsonl": 99 },
    });
    const directory = await writeDataset(files, manifest);
    await expect(loadFromDir(directory)).rejects.toThrow(/行数/);
  });

  it("行数与 counts 不一致", async () => {
    const files = dataset();
    const manifest = manifestFor(files, {
      counts: { teachers: 5, courses: 1, evaluations: 2 },
    });
    const directory = await writeDataset(files, manifest);
    await expect(loadFromDir(directory)).rejects.toThrow(/counts/);
  });

  it("不支持的 schema_version", async () => {
    const files = dataset();
    const manifest = manifestFor(files, { schemaVersion: 2 });
    const directory = await writeDataset(files, manifest);
    await expect(loadFromDir(directory)).rejects.toThrow(/schema_version/);
  });

  it("非法 JSON 行", async () => {
    const files = dataset();
    files["courses.jsonl"] = "{not json}\n";
    const manifest = manifestFor(files, {
      counts: { teachers: 2, courses: 1, evaluations: 2 },
    });
    const directory = await writeDataset(files, manifest);
    await expect(loadFromDir(directory)).rejects.toThrow(/courses\.jsonl/);
  });

  it("缺少 manifest", async () => {
    const directory = await makeDir();
    await writeFile(join(directory, "teachers.jsonl"), "", "utf8");
    await expect(loadFromDir(directory)).rejects.toBeInstanceOf(
      RatingsLoadError,
    );
  });
});
