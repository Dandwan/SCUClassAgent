/**
 * 配置模块 — 集中管理所有配置项。
 *
 * 逐项对齐原 Python `config.py` 的环境变量、默认值与 JSON 型环境变量解析；
 * 既有环境变量名全部保留。新增 HOST / PORT 的 Node 默认监听、COURSE_CACHE_DIR
 * 与 APP_SETTINGS_FILE 两个运行数据路径。禁止在其他文件散落硬编码配置。
 */

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export interface PeriodTimeConfig {
  period: number;
  start: string;
  end: string;
}

export interface StressWeightsConfig {
  per_period: number;
  early_penalty: number;
  late_penalty: number;
  consecutive_penalty: number;
  campus_transfer_penalty: number;
}

/** 读取环境变量的最小接口，便于测试时注入独立环境。 */
export type EnvRecord = Record<string, string | undefined>;

export interface Settings {
  // ── 教务系统 ──────────────────────────────────────────────
  jwBaseUrl: string;
  jwAllowedDomains: string[];
  planCode: string;
  // ── 服务监听与开发 ────────────────────────────────────────
  host: string;
  port: number;
  corsOrigins: string[];
  proxyTimeout: number;
  maxRedirects: number;
  scraperInterval: number;
  sessionIdleMinutes: number;
  cacheTtl: number;
  /** 全量/批量刷新已选人数时的并发上限（1–16，默认 8）。 */
  enrollmentRefreshConcurrency: number;
  /** 人数记录超过该秒数视为过期并需要重新刷新（默认 12 小时）。 */
  enrollmentStaleSeconds: number;
  sessionSecret: string;
  debug: boolean;
  // ── 模拟课表（计划）──────────────────────────────────────
  planStoreDir: string;
  planAnalysisIterations: number;
  defaultPeriodTimes: PeriodTimeConfig[];
  defaultSleepWashMinutes: number;
  defaultNapSufficientMinutes: number;
  defaultStressWeights: StressWeightsConfig;
  defaultTotalWeeks: number;
  defaultCampusTransferMinutes: number;
  // ── 基本要求默认值 ────────────────────────────────────────
  defaultRequiredCourses: string[];
  defaultPreferredTags: string[];
  defaultAvoidTags: string[];
  defaultInterestDirections: string[];
  defaultDisinterestDirections: string[];
  defaultExtraNotes: string;
  // ── AI 上游设置 ───────────────────────────────────────────
  aiConfigDir: string;
  aiMasterKeyPath: string;
  aiProvidersFile: string;
  planVersionLimit: number;
  aiSystemPrompt: string;
  // ── 教师评价数据 ──────────────────────────────────────────
  ratingsDir: string;
  ratingsMaxZipMb: number;
  /** 安装包内置评价库 zip 路径；空表示没有内置数据。 */
  builtinRatingsZip: string;
  // ── 运行数据路径（任务 012 s1；013 s1 统一到平台标准目录）─
  /** 统一数据根目录：旧缓存与配置目录会幂等迁移到这里。 */
  dataDir: string;
  courseCacheDir: string;
  appSettingsFile: string;
  sessionsDir: string;
  credentialsFile: string;
}

// 12 节默认作息：四川大学作息表（仅在用户未自定义时使用；可环境变量覆盖）。
export const DEFAULT_PERIOD_TIMES: readonly PeriodTimeConfig[] = Object.freeze([
  { period: 1, start: "08:15", end: "09:00" },
  { period: 2, start: "09:10", end: "09:55" },
  { period: 3, start: "10:15", end: "11:00" },
  { period: 4, start: "11:10", end: "11:55" },
  { period: 5, start: "13:50", end: "14:35" },
  { period: 6, start: "14:45", end: "15:30" },
  { period: 7, start: "15:40", end: "16:25" },
  { period: 8, start: "16:45", end: "17:30" },
  { period: 9, start: "17:40", end: "18:25" },
  { period: 10, start: "19:20", end: "20:05" },
  { period: 11, start: "20:15", end: "21:00" },
  { period: 12, start: "21:10", end: "21:55" },
]);

export const DEFAULT_STRESS_WEIGHTS: Readonly<StressWeightsConfig> =
  Object.freeze({
    per_period: 1.0,
    early_penalty: 1.0,
    late_penalty: 1.0,
    consecutive_penalty: 0.5,
    campus_transfer_penalty: 2.0,
  });

// 基本要求默认值（任务 007 s1）。词条仅作提示词上下文，不参与硬性判定。
export const DEFAULT_REQUIRED_COURSES: readonly string[] = Object.freeze([
  "英语",
  "体育",
]);

export const DEFAULT_PREFERRED_TAGS: readonly string[] = Object.freeze([
  "有趣",
  "轻松",
  "给分高",
  "水课",
  "有价值",
  "老师讲课好",
  "选中概率高",
  "本校区",
  "接受跨校区",
]);

export const DEFAULT_AVOID_TAGS: readonly string[] = Object.freeze([
  "给分低",
  "考勤频繁",
  "作业多",
  "早八",
  "晚课",
]);

export const DEFAULT_EXTRA_NOTES: string =
  "分析所有尽可能符合条件的课程。同一门课程要分析不同的老师。\n\n" +
  "模拟课表分为候选课表和临时展示课表，这只是使用约定，不做规则区分。" +
  "你可以创建多个临时展示课表，把不同选课方案写进去供我翻阅；" +
  "我提出意见后，直接在对应临时课表上修改。当我表示满意时，" +
  "你可以把该临时课表改名为候选课表，并清理你创建的其他临时课表；" +
  "你也可以同时管理多个候选课表。请使用改名、复制、删除等计划工具维护这些课表。";

// AI Agent 默认系统提示词（可在环境变量 AI_SYSTEM_PROMPT 中整体覆盖）。
// 仅描述模拟课表操作边界；真实选课由工具白名单在代码层禁止，不依赖提示词。
export const DEFAULT_AI_SYSTEM_PROMPT: string =
  "你是四川大学选课辅助助手。你只能操作本地的模拟课表，" +
  "绝不能执行真实选课、退课或抢课。" +
  "需要课程、计划、指标或优化信息时，优先调用提供的工具，不要臆测。" +
  "信息不足或需要在多个方案之间取舍时，先调用 ask_user 向用户提问。" +
  "所有计划修改都可以通过版本历史回滚；回答简洁、准确，使用中文。";

function envString(env: EnvRecord, name: string, fallback: string): string {
  const raw = env[name];
  return raw === undefined ? fallback : raw;
}

function envInt(env: EnvRecord, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function envFloat(env: EnvRecord, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 把整数限制在 `[min, max]` 区间内。 */
function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 读取 JSON 格式环境变量；缺失或非法时回退默认值（与 Python `_json_env` 一致）。 */
function jsonEnv<T>(env: EnvRecord, name: string, fallback: T): T {
  const raw = env[name];
  if (!raw) {
    return cloneJson(fallback);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return cloneJson(fallback);
  }
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

/**
 * 平台标准数据目录（任务 013 s1）。
 *
 * - Windows：`%APPDATA%\scu-course-tool`（缺失时回退 `~/AppData/Roaming`）；
 * - macOS：`~/Library/Application Support/scu-course-tool`；
 * - 其他平台：`$XDG_DATA_HOME/scu-course-tool` 或 `~/.local/share/scu-course-tool`。
 *
 * `env` 与 `platform` 可注入，便于测试不依赖真实 home 与当前系统。
 */
export function defaultDataDir(
  env: EnvRecord = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    const base = appData ? appData : join(homedir(), "AppData", "Roaming");
    return join(base, "scu-course-tool");
  }
  if (platform === "darwin") {
    return join(
      homedir(),
      "Library",
      "Application Support",
      "scu-course-tool",
    );
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  const base = xdgDataHome ? xdgDataHome : join(homedir(), ".local", "share");
  return join(base, "scu-course-tool");
}

/**
 * 从给定环境构造配置。默认读取 `process.env`；测试可传入自定义对象。
 * 每次调用返回独立对象，数组/对象默认值不会在多次调用间共享。
 */
export function loadSettings(env: EnvRecord = process.env): Settings {
  const dataDir = envString(env, "SCU_DATA_DIR", defaultDataDir(env));
  const aiDir = envString(env, "AI_CONFIG_DIR", dataDir);
  return {
    jwBaseUrl: envString(env, "JW_BASE_URL", "http://zhjw.scu.edu.cn"),
    jwAllowedDomains: ["zhjw.scu.edu.cn", "ua.scu.edu.cn", "sso.scu.edu.cn"],
    planCode: envString(env, "PLAN_CODE", "2026-2027-1-1"),
    // 原 Python 默认 0.0.0.0；任务 012 起默认仅监听本机。
    host: envString(env, "HOST", "127.0.0.1"),
    port: envInt(env, "PORT", 8000),
    corsOrigins: [
      "http://localhost:3456",
      "http://localhost:5173",
      "http://127.0.0.1:3456",
      "http://127.0.0.1:5173",
    ],
    proxyTimeout: envInt(env, "PROXY_TIMEOUT", 30),
    maxRedirects: envInt(env, "MAX_REDIRECTS", 10),
    scraperInterval: envFloat(env, "SCRAPER_INTERVAL", 0.5),
    sessionIdleMinutes: envInt(env, "SESSION_IDLE_MINUTES", 30),
    cacheTtl: envInt(env, "CACHE_TTL", 300),
    enrollmentRefreshConcurrency: clampInt(
      envInt(env, "ENROLLMENT_REFRESH_CONCURRENCY", 8),
      1,
      16,
    ),
    enrollmentStaleSeconds: envInt(env, "ENROLLMENT_STALE_SECONDS", 43200),
    sessionSecret: envString(env, "SESSION_SECRET", randomBytes(32).toString("hex")),
    debug: (env.DEBUG ?? "").toLowerCase() === "true",

    planStoreDir: envString(env, "PLAN_STORE_DIR", join(dataDir, "plans")),
    planAnalysisIterations: envInt(env, "PLAN_ANALYSIS_ITERATIONS", 1000),
    defaultPeriodTimes: jsonEnv<PeriodTimeConfig[]>(
      env,
      "DEFAULT_PERIOD_TIMES",
      [...DEFAULT_PERIOD_TIMES],
    ),
    defaultSleepWashMinutes: envInt(env, "DEFAULT_SLEEP_WASH_MINUTES", 540),
    defaultNapSufficientMinutes: envInt(
      env,
      "DEFAULT_NAP_SUFFICIENT_MINUTES",
      60,
    ),
    defaultStressWeights: jsonEnv<StressWeightsConfig>(
      env,
      "DEFAULT_STRESS_WEIGHTS",
      { ...DEFAULT_STRESS_WEIGHTS },
    ),
    defaultTotalWeeks: envInt(env, "DEFAULT_TOTAL_WEEKS", 16),
    defaultCampusTransferMinutes: envInt(
      env,
      "DEFAULT_CAMPUS_TRANSFER_MINUTES",
      30,
    ),
    defaultRequiredCourses: jsonEnv<string[]>(
      env,
      "DEFAULT_REQUIRED_COURSES",
      [...DEFAULT_REQUIRED_COURSES],
    ),
    defaultPreferredTags: jsonEnv<string[]>(
      env,
      "DEFAULT_PREFERRED_TAGS",
      [...DEFAULT_PREFERRED_TAGS],
    ),
    defaultAvoidTags: jsonEnv<string[]>(
      env,
      "DEFAULT_AVOID_TAGS",
      [...DEFAULT_AVOID_TAGS],
    ),
    defaultInterestDirections: jsonEnv(
      env,
      "DEFAULT_INTEREST_DIRECTIONS",
      [] as string[],
    ),
    defaultDisinterestDirections: jsonEnv(
      env,
      "DEFAULT_DISINTEREST_DIRECTIONS",
      [] as string[],
    ),
    defaultExtraNotes: envString(
      env,
      "DEFAULT_EXTRA_NOTES",
      DEFAULT_EXTRA_NOTES,
    ),

    aiConfigDir: aiDir,
    aiMasterKeyPath: envString(
      env,
      "AI_MASTER_KEY_PATH",
      join(aiDir, "ai_master.key"),
    ),
    aiProvidersFile: envString(
      env,
      "AI_PROVIDERS_FILE",
      join(aiDir, "ai_providers.json"),
    ),
    planVersionLimit: envInt(env, "PLAN_VERSION_LIMIT", 50),
    aiSystemPrompt: envString(
      env,
      "AI_SYSTEM_PROMPT",
      DEFAULT_AI_SYSTEM_PROMPT,
    ),

    ratingsDir: envString(env, "RATINGS_DIR", join(dataDir, "ratings")),
    ratingsMaxZipMb: envInt(env, "RATINGS_MAX_ZIP_MB", 50),
    builtinRatingsZip: envString(env, "BUILTIN_RATINGS_ZIP", ""),

    dataDir,
    courseCacheDir: envString(
      env,
      "COURSE_CACHE_DIR",
      join(dataDir, "courses"),
    ),
    appSettingsFile: envString(
      env,
      "APP_SETTINGS_FILE",
      join(dataDir, "app.json"),
    ),
    sessionsDir: envString(env, "SESSIONS_DIR", join(dataDir, "sessions")),
    credentialsFile: envString(
      env,
      "CREDENTIALS_FILE",
      join(dataDir, "credentials.json"),
    ),
  };
}

/** 进程级配置单例。 */
export const settings: Settings = loadSettings();
