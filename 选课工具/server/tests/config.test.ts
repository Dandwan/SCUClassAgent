import { homedir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_AVOID_TAGS,
  DEFAULT_EXTRA_NOTES,
  DEFAULT_PERIOD_TIMES,
  DEFAULT_PREFERRED_TAGS,
  DEFAULT_REQUIRED_COURSES,
  DEFAULT_STRESS_WEIGHTS,
  defaultDataDir,
  loadSettings,
} from "../src/config.js";

describe("loadSettings 默认值", () => {
  it("提供 Node 版默认监听与既有配置默认值", () => {
    const settings = loadSettings({});

    expect(settings.jwBaseUrl).toBe("http://zhjw.scu.edu.cn");
    expect(settings.jwAllowedDomains).toEqual([
      "zhjw.scu.edu.cn",
      "ua.scu.edu.cn",
      "sso.scu.edu.cn",
    ]);
    expect(settings.planCode).toBe("2026-2027-1-1");
    expect(settings.host).toBe("127.0.0.1");
    expect(settings.port).toBe(8000);
    expect(settings.corsOrigins).toContain("http://localhost:3456");
    expect(settings.proxyTimeout).toBe(30);
    expect(settings.maxRedirects).toBe(10);
    expect(settings.scraperInterval).toBe(0.5);
    expect(settings.sessionIdleMinutes).toBe(30);
    expect(settings.cacheTtl).toBe(300);
    expect(settings.enrollmentRefreshConcurrency).toBe(8);
    expect(settings.enrollmentStaleSeconds).toBe(43200);
    expect(settings.debug).toBe(false);
    expect(settings.sessionSecret).toMatch(/^[0-9a-f]{64}$/);
  });

  it("保留模拟课表、基本要求与 AI 默认常量", () => {
    const settings = loadSettings({});

    expect(settings.defaultPeriodTimes).toEqual(DEFAULT_PERIOD_TIMES);
    expect(settings.defaultPeriodTimes).toHaveLength(12);
    expect(settings.defaultPeriodTimes[0]).toEqual({
      period: 1,
      start: "08:15",
      end: "09:00",
    });
    expect(settings.defaultSleepWashMinutes).toBe(540);
    expect(settings.defaultNapSufficientMinutes).toBe(60);
    expect(settings.defaultStressWeights).toEqual(DEFAULT_STRESS_WEIGHTS);
    expect(settings.defaultTotalWeeks).toBe(16);
    expect(settings.defaultCampusTransferMinutes).toBe(30);
    expect(settings.planAnalysisIterations).toBe(1000);
    expect(settings.planVersionLimit).toBe(50);

    expect(settings.defaultRequiredCourses).toEqual(DEFAULT_REQUIRED_COURSES);
    expect(settings.defaultPreferredTags).toEqual(DEFAULT_PREFERRED_TAGS);
    expect(settings.defaultAvoidTags).toEqual(DEFAULT_AVOID_TAGS);
    expect(settings.defaultInterestDirections).toEqual([]);
    expect(settings.defaultDisinterestDirections).toEqual([]);
    expect(settings.defaultExtraNotes).toBe(DEFAULT_EXTRA_NOTES);
    expect(settings.defaultExtraNotes).toContain(
      "分析所有尽可能符合条件的课程。同一门课程要分析不同的老师。",
    );
    expect(settings.defaultExtraNotes).toContain("候选课表");
    expect(settings.aiSystemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(settings.aiSystemPrompt).toContain("ask_user");
  });

  it("默认数据目录位于平台标准目录且各子路径基于 dataDir", () => {
    const settings = loadSettings({});
    const dataDir = defaultDataDir({}, process.platform);

    expect(settings.dataDir).toBe(dataDir);
    expect(settings.planStoreDir).toBe(join(dataDir, "plans"));
    expect(settings.courseCacheDir).toBe(join(dataDir, "courses"));
    expect(settings.appSettingsFile).toBe(join(dataDir, "app.json"));
    expect(settings.sessionsDir).toBe(join(dataDir, "sessions"));
    expect(settings.credentialsFile).toBe(join(dataDir, "credentials.json"));
    expect(settings.aiConfigDir).toBe(dataDir);
    expect(settings.aiMasterKeyPath).toBe(join(dataDir, "ai_master.key"));
    expect(settings.aiProvidersFile).toBe(join(dataDir, "ai_providers.json"));
    expect(settings.ratingsDir).toBe(join(dataDir, "ratings"));
    expect(settings.ratingsMaxZipMb).toBe(50);
    expect(dataDir.startsWith(homedir())).toBe(true);
  });

  it("每次调用返回独立的默认数组", () => {
    const first = loadSettings({});
    first.defaultRequiredCourses.push("数学");
    first.defaultPeriodTimes.pop();

    const second = loadSettings({});
    expect(second.defaultRequiredCourses).toEqual(["英语", "体育"]);
    expect(second.defaultPeriodTimes).toHaveLength(12);
  });
});

describe("loadSettings 环境变量", () => {
  it("读取标量环境变量覆盖", () => {
    const settings = loadSettings({
      JW_BASE_URL: "http://example.edu",
      PLAN_CODE: "2025-2026-2-1",
      HOST: "0.0.0.0",
      PORT: "9000",
      PROXY_TIMEOUT: "12",
      MAX_REDIRECTS: "3",
      SCRAPER_INTERVAL: "1.25",
      SESSION_IDLE_MINUTES: "10",
      CACHE_TTL: "60",
      ENROLLMENT_REFRESH_CONCURRENCY: "4",
      ENROLLMENT_STALE_SECONDS: "600",
      SESSION_SECRET: "explicit-secret",
      DEBUG: "TRUE",
      PLAN_STORE_DIR: "/tmp/plans",
      PLAN_ANALYSIS_ITERATIONS: "500",
      PLAN_VERSION_LIMIT: "10",
      DEFAULT_SLEEP_WASH_MINUTES: "480",
      DEFAULT_NAP_SUFFICIENT_MINUTES: "45",
      DEFAULT_TOTAL_WEEKS: "18",
      DEFAULT_CAMPUS_TRANSFER_MINUTES: "20",
      DEFAULT_EXTRA_NOTES: "custom notes",
      AI_SYSTEM_PROMPT: "custom prompt",
      RATINGS_DIR: "/tmp/ratings",
      RATINGS_MAX_ZIP_MB: "100",
      COURSE_CACHE_DIR: "/tmp/courses",
      APP_SETTINGS_FILE: "/tmp/app.json",
      SCU_DATA_DIR: "/tmp/scu-data",
      SESSIONS_DIR: "/tmp/sessions",
      CREDENTIALS_FILE: "/tmp/credentials.json",
    });

    expect(settings.jwBaseUrl).toBe("http://example.edu");
    expect(settings.planCode).toBe("2025-2026-2-1");
    expect(settings.host).toBe("0.0.0.0");
    expect(settings.port).toBe(9000);
    expect(settings.proxyTimeout).toBe(12);
    expect(settings.maxRedirects).toBe(3);
    expect(settings.scraperInterval).toBe(1.25);
    expect(settings.sessionIdleMinutes).toBe(10);
    expect(settings.cacheTtl).toBe(60);
    expect(settings.enrollmentRefreshConcurrency).toBe(4);
    expect(settings.enrollmentStaleSeconds).toBe(600);
    expect(settings.sessionSecret).toBe("explicit-secret");
    expect(settings.debug).toBe(true);
    expect(settings.planStoreDir).toBe("/tmp/plans");
    expect(settings.planAnalysisIterations).toBe(500);
    expect(settings.planVersionLimit).toBe(10);
    expect(settings.defaultSleepWashMinutes).toBe(480);
    expect(settings.defaultNapSufficientMinutes).toBe(45);
    expect(settings.defaultTotalWeeks).toBe(18);
    expect(settings.defaultCampusTransferMinutes).toBe(20);
    expect(settings.defaultExtraNotes).toBe("custom notes");
    expect(settings.aiSystemPrompt).toBe("custom prompt");
    expect(settings.ratingsDir).toBe("/tmp/ratings");
    expect(settings.ratingsMaxZipMb).toBe(100);
    expect(settings.courseCacheDir).toBe("/tmp/courses");
    expect(settings.appSettingsFile).toBe("/tmp/app.json");
    expect(settings.dataDir).toBe("/tmp/scu-data");
    expect(settings.sessionsDir).toBe("/tmp/sessions");
    expect(settings.credentialsFile).toBe("/tmp/credentials.json");
  });

  it("SCU_DATA_DIR 生效时其余默认子路径跟随推导", () => {
    const settings = loadSettings({ SCU_DATA_DIR: "/tmp/unified" });

    expect(settings.dataDir).toBe("/tmp/unified");
    expect(settings.planStoreDir).toBe("/tmp/unified/plans");
    expect(settings.courseCacheDir).toBe("/tmp/unified/courses");
    expect(settings.appSettingsFile).toBe("/tmp/unified/app.json");
    expect(settings.sessionsDir).toBe("/tmp/unified/sessions");
    expect(settings.credentialsFile).toBe("/tmp/unified/credentials.json");
    expect(settings.aiConfigDir).toBe("/tmp/unified");
    expect(settings.aiMasterKeyPath).toBe("/tmp/unified/ai_master.key");
    expect(settings.ratingsDir).toBe("/tmp/unified/ratings");
  });

  it("解析 JSON 型环境变量", () => {
    const settings = loadSettings({
      DEFAULT_PERIOD_TIMES: JSON.stringify([
        { period: 1, start: "07:00", end: "07:45" },
      ]),
      DEFAULT_STRESS_WEIGHTS: JSON.stringify({
        per_period: 2,
        early_penalty: 0,
        late_penalty: 0,
        consecutive_penalty: 0,
        campus_transfer_penalty: 0,
      }),
      DEFAULT_REQUIRED_COURSES: JSON.stringify(["数学"]),
      DEFAULT_PREFERRED_TAGS: JSON.stringify(["硬核"]),
      DEFAULT_AVOID_TAGS: JSON.stringify(["太早"]),
      DEFAULT_INTEREST_DIRECTIONS: JSON.stringify(["系统"]),
      DEFAULT_DISINTEREST_DIRECTIONS: JSON.stringify(["背书"]),
    });

    expect(settings.defaultPeriodTimes).toEqual([
      { period: 1, start: "07:00", end: "07:45" },
    ]);
    expect(settings.defaultStressWeights.per_period).toBe(2);
    expect(settings.defaultRequiredCourses).toEqual(["数学"]);
    expect(settings.defaultPreferredTags).toEqual(["硬核"]);
    expect(settings.defaultAvoidTags).toEqual(["太早"]);
    expect(settings.defaultInterestDirections).toEqual(["系统"]);
    expect(settings.defaultDisinterestDirections).toEqual(["背书"]);
  });

  it("JSON 环境变量非法时回退默认值", () => {
    const settings = loadSettings({
      DEFAULT_REQUIRED_COURSES: "not-json",
      DEFAULT_PERIOD_TIMES: "not-json",
      DEFAULT_STRESS_WEIGHTS: "not-json",
      DEFAULT_PREFERRED_TAGS: "",
      DEFAULT_AVOID_TAGS: "{broken",
    });

    expect(settings.defaultRequiredCourses).toEqual(["英语", "体育"]);
    expect(settings.defaultPeriodTimes).toHaveLength(12);
    expect(settings.defaultStressWeights).toEqual(DEFAULT_STRESS_WEIGHTS);
    expect(settings.defaultPreferredTags).toEqual(DEFAULT_PREFERRED_TAGS);
    expect(settings.defaultAvoidTags).toEqual(DEFAULT_AVOID_TAGS);
  });

  it("数字环境变量非法或为空时回退默认值", () => {
    const settings = loadSettings({
      PORT: "abc",
      SCRAPER_INTERVAL: "not-a-number",
      CACHE_TTL: "1.5",
      PLAN_ANALYSIS_ITERATIONS: "",
    });

    expect(settings.port).toBe(8000);
    expect(settings.scraperInterval).toBe(0.5);
    expect(settings.cacheTtl).toBe(300);
    expect(settings.planAnalysisIterations).toBe(1000);
  });

  it("人数刷新并发限制在 1–16", () => {
    expect(
      loadSettings({ ENROLLMENT_REFRESH_CONCURRENCY: "99" })
        .enrollmentRefreshConcurrency,
    ).toBe(16);
    expect(
      loadSettings({ ENROLLMENT_REFRESH_CONCURRENCY: "0" })
        .enrollmentRefreshConcurrency,
    ).toBe(1);
    expect(
      loadSettings({ ENROLLMENT_REFRESH_CONCURRENCY: "abc" })
        .enrollmentRefreshConcurrency,
    ).toBe(8);
  });

  it("AI 子路径随 AI_CONFIG_DIR 推导，可分别覆盖", () => {
    const derived = loadSettings({ AI_CONFIG_DIR: "/custom/ai" });
    expect(derived.aiConfigDir).toBe("/custom/ai");
    expect(derived.aiMasterKeyPath).toBe(join("/custom/ai", "ai_master.key"));
    expect(derived.aiProvidersFile).toBe(
      join("/custom/ai", "ai_providers.json"),
    );

    const explicit = loadSettings({
      AI_CONFIG_DIR: "/custom/ai",
      AI_MASTER_KEY_PATH: "/custom/key.pem",
      AI_PROVIDERS_FILE: "/custom/providers.json",
    });
    expect(explicit.aiMasterKeyPath).toBe("/custom/key.pem");
    expect(explicit.aiProvidersFile).toBe("/custom/providers.json");
  });
});
