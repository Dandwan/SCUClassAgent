import { readFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { defaultDataDir } from "../src/config.js";
import {
  migrateLegacyData,
  type MigrationLogger,
} from "../src/dataDir.js";

const tempDirs: string[] = [];
const silentLogger: MigrationLogger = { info: () => undefined, warn: () => undefined };

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

interface Fixture {
  root: string;
  dataDir: string;
  legacyConfigDir: string;
  legacyCacheDir: string;
}

async function makeFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "scu-datadir-"));
  tempDirs.push(root);
  const dataDir = join(root, "data");
  const legacyConfigDir = join(root, "legacy-config");
  const legacyCacheDir = join(root, "legacy-cache");

  await mkdir(legacyConfigDir, { recursive: true });
  await mkdir(legacyCacheDir, { recursive: true });

  await writeFile(join(legacyConfigDir, "ai_master.key"), "key-content", "utf8");
  await writeFile(
    join(legacyConfigDir, "ai_providers.json"),
    '{"version":1,"clients":{}}',
    "utf8",
  );
  await writeFile(
    join(legacyConfigDir, "ratings.json"),
    '{"enabled":true}',
    "utf8",
  );
  await writeFile(join(legacyConfigDir, "app.json"), '{"lanAccess":false}', "utf8");
  await mkdir(join(legacyConfigDir, "ratings"), { recursive: true });
  await writeFile(
    join(legacyConfigDir, "ratings", "manifest.json"),
    '{"version":1}',
    "utf8",
  );

  await mkdir(join(legacyCacheDir, "sessions"), { recursive: true });
  await writeFile(
    join(legacyCacheDir, "sessions", "abc.json"),
    '{"cookies":[]}',
    "utf8",
  );
  await mkdir(join(legacyCacheDir, "plans"), { recursive: true });
  await writeFile(
    join(legacyCacheDir, "plans", "plan.json"),
    '{"id":"p1"}',
    "utf8",
  );
  await mkdir(join(legacyCacheDir, "courses"), { recursive: true });
  await writeFile(
    join(legacyCacheDir, "courses", "courses.json"),
    "[]",
    "utf8",
  );
  await writeFile(join(legacyCacheDir, "unknown.txt"), "keep-me", "utf8");

  return { root, dataDir, legacyConfigDir, legacyCacheDir };
}

describe("defaultDataDir 平台解析", () => {
  it("Linux 使用 XDG_DATA_HOME 或 ~/.local/share", () => {
    expect(defaultDataDir({ XDG_DATA_HOME: "/xdg/data" }, "linux")).toBe(
      join("/xdg/data", "scu-course-tool"),
    );
    expect(defaultDataDir({}, "linux")).toBe(
      join(homedir(), ".local", "share", "scu-course-tool"),
    );
  });

  it("macOS 使用 Application Support", () => {
    expect(defaultDataDir({}, "darwin")).toBe(
      join(
        homedir(),
        "Library",
        "Application Support",
        "scu-course-tool",
      ),
    );
  });

  it("Windows 使用 APPDATA，缺失时回退用户目录", () => {
    const appData = join("C:", "Users", "tester", "AppData", "Roaming");
    expect(defaultDataDir({ APPDATA: appData }, "win32")).toBe(
      join(appData, "scu-course-tool"),
    );
    expect(defaultDataDir({}, "win32")).toBe(
      join(homedir(), "AppData", "Roaming", "scu-course-tool"),
    );
  });
});

describe("migrateLegacyData", () => {
  it("迁移既有条目到统一目录并保留旧目录中的未知文件", async () => {
    const fixture = await makeFixture();
    const result = await migrateLegacyData({
      dataDir: fixture.dataDir,
      legacyConfigDir: fixture.legacyConfigDir,
      legacyCacheDir: fixture.legacyCacheDir,
      logger: silentLogger,
    });

    expect(result.failed).toEqual([]);
    expect(result.migrated).toHaveLength(8);
    expect(result.dataDir).toBe(fixture.dataDir);

    expect(
      await readFile(join(fixture.dataDir, "ai_master.key"), "utf8"),
    ).toBe("key-content");
    expect(
      await readFile(join(fixture.dataDir, "ratings", "manifest.json"), "utf8"),
    ).toBe('{"version":1}');
    expect(
      await readFile(join(fixture.dataDir, "plans", "plan.json"), "utf8"),
    ).toBe('{"id":"p1"}');
    expect(
      await readFile(join(fixture.dataDir, "courses", "courses.json"), "utf8"),
    ).toBe("[]");
    expect(
      await readFile(join(fixture.dataDir, "sessions", "abc.json"), "utf8"),
    ).toBe('{"cookies":[]}');

    // 未知文件不迁移、不删除。
    expect(await exists(join(fixture.legacyCacheDir, "unknown.txt"))).toBe(true);

    // 已迁移的源条目不再残留。
    expect(await exists(join(fixture.legacyConfigDir, "ai_master.key"))).toBe(
      false,
    );
    expect(await exists(join(fixture.legacyCacheDir, "plans"))).toBe(false);
  });

  it("重复迁移幂等且不报错", async () => {
    const fixture = await makeFixture();
    const options = {
      dataDir: fixture.dataDir,
      legacyConfigDir: fixture.legacyConfigDir,
      legacyCacheDir: fixture.legacyCacheDir,
      logger: silentLogger,
    };
    await migrateLegacyData(options);
    const second = await migrateLegacyData(options);

    expect(second.migrated).toEqual([]);
    expect(second.skipped).toEqual([]);
    expect(second.failed).toEqual([]);
    expect(
      await readFile(join(fixture.dataDir, "ai_master.key"), "utf8"),
    ).toBe("key-content");
  });

  it("目标已存在时不覆盖并保留源数据", async () => {
    const fixture = await makeFixture();
    await mkdir(join(fixture.dataDir, "plans"), { recursive: true });
    await writeFile(
      join(fixture.dataDir, "plans", "plan.json"),
      '{"id":"new"}',
      "utf8",
    );

    const result = await migrateLegacyData({
      dataDir: fixture.dataDir,
      legacyConfigDir: fixture.legacyConfigDir,
      legacyCacheDir: fixture.legacyCacheDir,
      logger: silentLogger,
    });

    expect(result.failed).toEqual([]);
    expect(result.skipped).toContain(
      join(fixture.legacyCacheDir, "plans"),
    );
    expect(
      await readFile(join(fixture.dataDir, "plans", "plan.json"), "utf8"),
    ).toBe('{"id":"new"}');
    expect(
      await readFile(join(fixture.legacyCacheDir, "plans", "plan.json"), "utf8"),
    ).toBe('{"id":"p1"}');
  });

  it("rename 遇到 EXDEV 时复制后删除源", async () => {
    const fixture = await makeFixture();
    const result = await migrateLegacyData({
      dataDir: fixture.dataDir,
      legacyConfigDir: fixture.legacyConfigDir,
      legacyCacheDir: fixture.legacyCacheDir,
      logger: silentLogger,
      moveOps: {
        rename: async () => {
          const error = new Error("cross-device link") as NodeJS.ErrnoException;
          error.code = "EXDEV";
          throw error;
        },
      },
    });

    expect(result.failed).toEqual([]);
    expect(result.migrated).toHaveLength(8);
    expect(
      await readFile(join(fixture.dataDir, "ai_master.key"), "utf8"),
    ).toBe("key-content");
    expect(
      await readFile(join(fixture.dataDir, "plans", "plan.json"), "utf8"),
    ).toBe('{"id":"p1"}');
    expect(await exists(join(fixture.legacyConfigDir, "ai_master.key"))).toBe(
      false,
    );
    expect(await exists(join(fixture.legacyCacheDir, "plans"))).toBe(false);
  });

  it("新旧目录相同时不执行迁移", async () => {
    const fixture = await makeFixture();
    const result = await migrateLegacyData({
      dataDir: fixture.legacyConfigDir,
      legacyConfigDir: fixture.legacyConfigDir,
      legacyCacheDir: fixture.legacyConfigDir,
      logger: silentLogger,
    });

    expect(result.migrated).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(
      await readFile(join(fixture.legacyConfigDir, "ai_master.key"), "utf8"),
    ).toBe("key-content");
  });
});
