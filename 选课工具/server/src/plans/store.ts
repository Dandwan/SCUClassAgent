/**
 * 模拟课表持久化（移植自 `backend/plans/store.py`）。
 *
 * 按客户端隔离地把计划数据落盘到项目外的运行数据目录：
 *   `<PLAN_STORE_DIR>/<sha256(client_id)[:32]>.json`
 * 文件结构：`{"settings": {...}, "plans": [...], "history": {...}}`，字段名与
 * 旧版逐字段一致；原子写入（临时文件 + rename、0600）、每个 client 一把异步锁。
 * 损坏 JSON 改名保留为 `.corrupt-<ts>` 后回退空状态。
 *
 * 读取旧格式时由 zod 补齐新增字段默认值（`PlanSettings` 的旧 JSON 兼容），
 * 不删除、不改名既有字段。`ensure_default_plan` 的课表获取与课程转换依赖由
 * 调用方注入（s6 路由层接入 scraper / courseResolver），保持幂等语义不变。
 */

import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { settings } from "../config.js";
import { errorMessage } from "../lib/errors.js";
import { sha256Hex } from "../lib/hash.js";
import { isNodeError, writeJsonFileAtomic } from "../lib/json.js";
import { KeyedMutex } from "../lib/lock.js";
import {
  planSettingsSchema,
  planSchema,
  planVersionDetailSchema,
  type EditablePlanKind,
  type Plan,
  type PlanItem,
  type PlanKind,
  type PlanSettings,
  type PlanSummary,
  type PlanVersionDetail,
  type PlanVersionSummary,
  type ScheduleCourse,
} from "../models/schemas.js";

export const MAX_VERSIONS = settings.planVersionLimit;
/** 恒定课表的固定名称；同 client 只允许一张。 */
export const CONSTANT_PLAN_NAME = "恒定课表";
const KIND_PRIORITY: Record<PlanKind, number> = {
  temporary: 0,
  constant: 1,
  candidate: 2,
};

/** 只减不增移除恒定课程的结果。 */
export interface ConstantRemovalResult {
  removed: PlanItem[];
  plan: Plan | null;
}

// ── 错误类型 ─────────────────────────────────────────────────

/** 计划不存在。 */
export class PlanNotFoundError extends Error {
  constructor(planId: string) {
    super(planId);
    this.name = "PlanNotFoundError";
  }
}

/** 同一计划中重复添加同一课程。 */
export class DuplicateItemError extends Error {
  constructor(identifier: string) {
    super(identifier);
    this.name = "DuplicateItemError";
  }
}

/** 课程项不存在。 */
export class ItemNotFoundError extends Error {
  constructor(identifier: string) {
    super(identifier);
    this.name = "ItemNotFoundError";
  }
}

/** 计划版本不存在。 */
export class VersionNotFoundError extends Error {
  constructor(versionId: string) {
    super(versionId);
    this.name = "VersionNotFoundError";
  }
}

// ── 类型 ─────────────────────────────────────────────────────

export type PlanSource = "manual" | "ai";

export interface PlanState {
  settings: PlanSettings;
  plans: Plan[];
  history: Record<string, PlanVersionDetail[]>;
}

export interface PlanStoreOptions {
  /** 默认读取 `settings.planStoreDir`；测试可传固定临时目录。 */
  baseDir?: string | (() => string);
  /** 每个计划的版本上限；默认 `settings.planVersionLimit`。 */
  versionLimit?: number | (() => number);
  /** `ensureDefaultPlan` 的依赖注入（s6 接入真实 scraper / courseResolver）。 */
  fetchSchedule?: (client: unknown) => Promise<ScheduleCourse[]>;
  scheduleCourseToItem?: (course: ScheduleCourse) => PlanItem;
  /** 仅用于告警日志；默认 console。 */
  logger?: { warn(message: string): void };
}

export interface EnsureDefaultPlanDeps {
  fetchSchedule?: (client: unknown) => Promise<ScheduleCourse[]>;
  scheduleCourseToItem?: (course: ScheduleCourse) => PlanItem;
}

// ── 通用帮助 ─────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 对齐 Python `Path(...).expanduser()` 的 `~` 展开。 */
function expandUser(path: string): string {
  if (path === "~") {
    return homedir();
  }
  if (path.startsWith("~/")) {
    return join(homedir(), path.slice(2));
  }
  return path;
}

function utcNowIso(): string {
  // 对齐 Python `datetime.now(timezone.utc).isoformat()`：
  // 2026-12-16T12:34:56.789000+00:00（6 位微秒 + 显式 +00:00）。
  const iso = new Date().toISOString();
  const withoutZ = iso.endsWith("Z") ? iso.slice(0, -1) : iso;
  const [datePart, timePart = "00:00:00"] = withoutZ.split("T");
  const [clock, millis = "000"] = timePart.split(".");
  return `${datePart}T${clock}.${millis.padEnd(3, "0")}000+00:00`;
}

function uuidHex(): string {
  return randomUUID().replaceAll("-", "");
}

/** Python `round(value, digits)` 的 half-even 近似。 */
function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) {
    return 0.0;
  }
  const factor = 10 ** digits;
  return roundHalfEven(value * factor) / factor + 0;
}

function roundHalfEven(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) {
    return floor;
  }
  if (diff > 0.5) {
    return floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
}

// ── 默认设置与归一化 ─────────────────────────────────────────

/** 由 config 构造默认设置（作息 + 内部阈值 + 基本要求默认值）。 */
export function defaultPlanSettings(): PlanSettings {
  return planSettingsSchema.parse({
    periods: settings.defaultPeriodTimes.map((period) => ({ ...period })),
    sleep_wash_minutes: settings.defaultSleepWashMinutes,
    nap_sufficient_minutes: settings.defaultNapSufficientMinutes,
    stress_weights: { ...settings.defaultStressWeights },
    my_major: "",
    my_grade: "",
    campus: "",
    expected_credits: 0.0,
    expected_course_count: 0,
    required_courses: [...settings.defaultRequiredCourses],
    preferred_tags: [...settings.defaultPreferredTags],
    avoid_tags: [...settings.defaultAvoidTags],
    interest_directions: [...settings.defaultInterestDirections],
    disinterest_directions: [...settings.defaultDisinterestDirections],
    extra_notes: settings.defaultExtraNotes,
    campus_transfer_minutes: settings.defaultCampusTransferMinutes,
  });
}

/** 兼容旧设置 JSON：缺失的新字段由默认设置补齐，用户显式填写保持原值。 */
export function normalizePlanSettings(raw: unknown): PlanSettings {
  if (
    raw === null ||
    raw === undefined ||
    (isPlainObject(raw) && Object.keys(raw).length === 0) ||
    (Array.isArray(raw) && raw.length === 0)
  ) {
    return defaultPlanSettings();
  }

  let value: PlanSettings;
  if (isPlainObject(raw)) {
    value = planSettingsSchema.parse({ ...defaultPlanSettings(), ...raw });
  } else {
    value = planSettingsSchema.parse(raw);
  }

  const periods =
    value.periods.length > 0
      ? [...value.periods].sort((a, b) => a.period - b.period)
      : defaultPlanSettings().periods;
  return { ...value, periods };
}

function emptyState(): PlanState {
  return { settings: defaultPlanSettings(), plans: [], history: {} };
}

// ── 解析与序列化 ─────────────────────────────────────────────

function parseHistory(
  rawHistory: unknown,
  plans: readonly Plan[],
  maxVersions: number,
  warn: (message: string) => void,
): Record<string, PlanVersionDetail[]> {
  if (!isPlainObject(rawHistory)) {
    if (rawHistory) {
      warn("Corrupt plan history (not an object), ignoring");
    }
    return {};
  }

  const history: Record<string, PlanVersionDetail[]> = {};
  for (const plan of plans) {
    const rawVersions = rawHistory[plan.id];
    if (
      rawVersions === undefined ||
      rawVersions === null ||
      (Array.isArray(rawVersions) && rawVersions.length === 0)
    ) {
      continue;
    }
    if (!Array.isArray(rawVersions)) {
      warn(`Corrupt history for plan ${plan.id} (not a list), ignoring`);
      continue;
    }
    let versions: PlanVersionDetail[];
    try {
      versions = rawVersions.map((version) =>
        planVersionDetailSchema.parse(version),
      );
    } catch (error) {
      warn(`Corrupt history for plan ${plan.id} (${errorMessage(error)}), ignoring`);
      continue;
    }
    // 只保留与计划 ID 一致且未超上限的版本，避免与其他计划串档。
    const filtered = versions.filter((version) => version.plan.id === plan.id);
    history[plan.id] = filtered.slice(-maxVersions);
  }
  return history;
}

function parseState(
  data: unknown,
  maxVersions: number,
  warn: (message: string) => void,
): PlanState {
  if (!isPlainObject(data)) {
    throw new Error("state 顶层不是对象");
  }
  const rawPlans = data.plans ? data.plans : [];
  if (!Array.isArray(rawPlans)) {
    throw new Error("plans 不是数组");
  }
  const plans = rawPlans.map((plan) => planSchema.parse(plan));
  return {
    settings: normalizePlanSettings(data.settings),
    plans,
    history: parseHistory(data.history, plans, maxVersions, warn),
  };
}

function serializeState(state: PlanState): unknown {
  const history: Record<string, unknown[]> = {};
  for (const [planId, versions] of Object.entries(state.history ?? {})) {
    if (!versions || versions.length === 0) {
      continue;
    }
    history[planId] = versions.map((version) =>
      planVersionDetailSchema.parse(version),
    );
  }
  return {
    settings: planSettingsSchema.parse(state.settings),
    plans: state.plans.map((plan) => planSchema.parse(plan)),
    history,
  };
}

// ── 存储类 ───────────────────────────────────────────────────

export class PlanStore {
  private readonly options: PlanStoreOptions;
  private readonly logger: { warn(message: string): void };
  private readonly mutex = new KeyedMutex();

  constructor(options: PlanStoreOptions = {}) {
    this.options = options;
    this.logger = options.logger ?? console;
  }

  baseDir(): string {
    const configured = this.options.baseDir;
    if (typeof configured === "function") {
      return expandUser(configured());
    }
    if (typeof configured === "string") {
      return expandUser(configured);
    }
    return expandUser(settings.planStoreDir);
  }

  maxVersions(): number {
    const configured = this.options.versionLimit;
    const value =
      typeof configured === "function"
        ? configured()
        : configured ?? MAX_VERSIONS;
    return Math.max(1, Math.trunc(value));
  }

  /** 客户端状态文件路径：`<dir>/<sha256(client_id)[:32]>.json`。 */
  statePath(clientId: string): string {
    const digest = sha256Hex(clientId).slice(0, 32);
    return join(this.baseDir(), `${digest}.json`);
  }

  private run<T>(clientId: string, task: () => Promise<T>): Promise<T> {
    return this.mutex.run(this.statePath(clientId), task);
  }

  private async quarantine(path: string): Promise<void> {
    const target = `${path}.corrupt-${Date.now()}`;
    try {
      await rename(path, target);
    } catch (error) {
      this.logger.warn(
        `Failed to quarantine corrupt plan file ${path}: ${errorMessage(error)}`,
      );
    }
  }

  private async loadUnlocked(clientId: string): Promise<PlanState> {
    const path = this.statePath(clientId);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return emptyState();
      }
      this.logger.warn(
        `Failed to read plan file ${path}: ${errorMessage(error)}`,
      );
      return emptyState();
    }

    try {
      return parseState(
        JSON.parse(raw) as unknown,
        this.maxVersions(),
        (message) => this.logger.warn(message),
      );
    } catch (error) {
      this.logger.warn(
        `Corrupt plan file ${path} (${errorMessage(error)}), quarantining`,
      );
      await this.quarantine(path);
      return emptyState();
    }
  }

  private async saveUnlocked(
    clientId: string,
    state: PlanState,
  ): Promise<void> {
    await writeJsonFileAtomic(
      this.statePath(clientId),
      serializeState(state),
      { mode: 0o600, dirMode: 0o700, indent: 2 },
    );
  }

  // ── 计划 CRUD ─────────────────────────────────────────────

  private buildPlan(
    name: string,
    items: readonly PlanItem[] = [],
    kind: PlanKind = "candidate",
  ): Plan {
    const now = utcNowIso();
    return {
      id: uuidHex(),
      name,
      kind,
      items: items.map((item) => structuredClone(item)),
      created_at: now,
      updated_at: now,
    };
  }

  private summarize(plan: Plan): PlanSummary {
    return {
      id: plan.id,
      name: plan.name,
      kind: plan.kind,
      item_count: plan.items.length,
      total_credit: roundTo(
        plan.items.reduce((total, item) => total + item.credit, 0),
        2,
      ),
      updated_at: plan.updated_at,
    };
  }

  private static itemKey(courseCode: string, seqCode: string): string {
    return `${courseCode}\u0000${seqCode}`;
  }

  /** 恒定课表课程键集合；无恒定课表时为空。 */
  private constantKeys(state: PlanState): Set<string> {
    const constant = state.plans.find((plan) => plan.kind === "constant");
    return new Set(
      (constant?.items ?? []).map((item) =>
        PlanStore.itemKey(item.course_code, item.seq_code),
      ),
    );
  }

  /**
   * 归一化待写入的课程项：
   * - 写入恒定课表时全部标记恒定；
   * - 写入其它方案时，与恒定课表同键的课程标记恒定，其余保持原标记。
   */
  private markConstant(
    state: PlanState,
    planKind: PlanKind,
    item: PlanItem,
  ): PlanItem {
    const copy = structuredClone(item);
    if (planKind === "constant") {
      copy.constant = true;
      return copy;
    }
    if (
      copy.constant ||
      this.constantKeys(state).has(
        PlanStore.itemKey(copy.course_code, copy.seq_code),
      )
    ) {
      copy.constant = true;
    }
    return copy;
  }

  private summarizeVersion(
    version: PlanVersionDetail,
  ): PlanVersionSummary {
    return {
      version_id: version.version_id,
      created_at: version.created_at,
      source: version.source,
      label: version.label,
      item_count: version.item_count,
      total_credit: version.total_credit,
    };
  }

  private recordVersion(
    state: PlanState,
    plan: Plan,
    source: PlanSource,
    label: string,
  ): PlanVersionDetail {
    const version: PlanVersionDetail = {
      version_id: uuidHex(),
      created_at: utcNowIso(),
      source,
      label,
      item_count: plan.items.length,
      total_credit: roundTo(
        plan.items.reduce((total, item) => total + item.credit, 0),
        2,
      ),
      plan: structuredClone(plan),
    };
    let versions = state.history[plan.id];
    if (!versions) {
      versions = [];
      state.history[plan.id] = versions;
    }
    versions.push(version);
    const limit = this.maxVersions();
    if (versions.length > limit) {
      versions.splice(0, versions.length - limit);
    }
    return version;
  }

  async listPlans(clientId: string): Promise<PlanSummary[]> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const summaries = state.plans
        .filter((plan) => plan.kind !== "constant")
        .map((plan) => this.summarize(plan));
      summaries.sort((a, b) => {
        const priority = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
        if (priority !== 0) {
          return priority;
        }
        return a.updated_at < b.updated_at
          ? 1
          : a.updated_at > b.updated_at
            ? -1
            : 0;
      });
      return summaries;
    });
  }

  async getPlan(clientId: string, planId: string): Promise<Plan | null> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      return state.plans.find((plan) => plan.id === planId) ?? null;
    });
  }

  async getConstantPlan(clientId: string): Promise<Plan | null> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      return state.plans.find((plan) => plan.kind === "constant") ?? null;
    });
  }

  async getConstantSummary(clientId: string): Promise<PlanSummary | null> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.kind === "constant");
      return plan ? this.summarize(plan) : null;
    });
  }

  /**
   * 建立恒定课表（同 client 单例）。
   *
   * - 无恒定课表且 `items` 非空：创建并返回 `created=true`；
   * - 已有恒定课表且课程非空：原样返回；
   * - 已有恒定课表但为空且 `items` 非空：用给定课程填充，`created=false`；
   * - `items` 为空：不创建空表，返回 `[false, null]` 或现有空表。
   */
  async createConstantPlan(
    clientId: string,
    items: readonly PlanItem[],
    source: PlanSource = "manual",
    label: string = "以教务课表建立恒定课表",
  ): Promise<[boolean, Plan | null]> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const existing = state.plans.find(
        (plan) => plan.kind === "constant",
      );
      if (existing && existing.items.length > 0) {
        return [false, existing];
      }
      if (items.length === 0) {
        return [false, existing ?? null];
      }

      const marked = items.map((item) => {
        const copy = structuredClone(item);
        copy.constant = true;
        return copy;
      });

      if (existing) {
        existing.items = marked;
        existing.updated_at = utcNowIso();
        this.recordVersion(state, existing, source, label);
        await this.saveUnlocked(clientId, state);
        return [false, existing];
      }

      const plan = this.buildPlan(CONSTANT_PLAN_NAME, marked, "constant");
      state.plans.push(plan);
      this.recordVersion(state, plan, source, label);
      await this.saveUnlocked(clientId, state);
      return [true, plan];
    });
  }

  /**
   * 新建普通方案（临时或候选）。
   *
   * 恒定课表不由此方法创建，避免绕过单例与固定名称约束。
   * 新方案默认带入当时恒定课表的课程（标记 `constant=true`），
   * 显式传入的课程与恒定课程按键去重，恒定课程优先。
   */
  async createPlan(
    clientId: string,
    name: string,
    items: readonly PlanItem[] = [],
    source: PlanSource = "manual",
    label: string = "",
    kind: EditablePlanKind = "candidate",
  ): Promise<Plan> {
    const trimmed = (name ?? "").trim();
    if (trimmed.length === 0) {
      throw new Error("计划名称不能为空");
    }

    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const constant = state.plans.find(
        (plan) => plan.kind === "constant",
      );
      const seeded: PlanItem[] = (constant?.items ?? []).map((item) => {
        const copy = structuredClone(item);
        copy.constant = true;
        return copy;
      });
      const seen = new Set(
        seeded.map((item) => PlanStore.itemKey(item.course_code, item.seq_code)),
      );
      for (const item of items) {
        const key = PlanStore.itemKey(item.course_code, item.seq_code);
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        seeded.push(this.markConstant(state, kind, item));
      }

      const plan = this.buildPlan(trimmed, seeded, kind);
      state.plans.push(plan);
      this.recordVersion(state, plan, source, label || "创建计划");
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  async deletePlan(clientId: string, planId: string): Promise<boolean> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const remaining = state.plans.filter((plan) => plan.id !== planId);
      if (remaining.length === state.plans.length) {
        return false;
      }
      state.plans = remaining;
      delete state.history[planId];
      await this.saveUnlocked(clientId, state);
      return true;
    });
  }

  async renamePlan(
    clientId: string,
    planId: string,
    name: string,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan | null> {
    const trimmed = (name ?? "").trim();
    if (trimmed.length === 0) {
      throw new Error("计划名称不能为空");
    }

    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        return null;
      }
      plan.name = trimmed;
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `重命名计划：${trimmed}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  async duplicatePlan(
    clientId: string,
    planId: string,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan | null> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const original = state.plans.find((plan) => plan.id === planId);
      if (!original) {
        return null;
      }
      const copyKind: EditablePlanKind =
        original.kind === "temporary" ? "temporary" : "candidate";
      const copy = this.buildPlan(
        `${original.name} 副本`,
        original.items,
        copyKind,
      );
      state.plans.push(copy);
      this.recordVersion(
        state,
        copy,
        source,
        label || `复制自计划 ${original.name}`,
      );
      await this.saveUnlocked(clientId, state);
      return copy;
    });
  }

  // ── 课程项 ───────────────────────────────────────────────

  private static sameCourse(
    item: PlanItem,
    courseCode: string,
    seqCode: string,
  ): boolean {
    return item.course_code === courseCode && item.seq_code === seqCode;
  }

  async addItem(
    clientId: string,
    planId: string,
    item: PlanItem,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    const identifier = `${item.course_code}_${item.seq_code}`;
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      if (
        plan.items.some((existing) =>
          PlanStore.sameCourse(existing, item.course_code, item.seq_code),
        )
      ) {
        throw new DuplicateItemError(identifier);
      }
      plan.items.push(this.markConstant(state, plan.kind, item));
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `添加课程 ${identifier}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  /** 原子批量加课；`replace=true` 时整体替换计划课程（单次快照）。 */
  async addItems(
    clientId: string,
    planId: string,
    items: readonly PlanItem[],
    replace: boolean = false,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }

      if (replace) {
        plan.items = items.map((item) =>
          this.markConstant(state, plan.kind, item),
        );
      } else {
        const seen = new Set(
          plan.items.map((item) => `${item.course_code}\u0000${item.seq_code}`),
        );
        for (const item of items) {
          const key = `${item.course_code}\u0000${item.seq_code}`;
          if (seen.has(key)) {
            throw new DuplicateItemError(
              `${item.course_code}_${item.seq_code}`,
            );
          }
          seen.add(key);
        }
        plan.items.push(
          ...items.map((item) => this.markConstant(state, plan.kind, item)),
        );
      }

      plan.updated_at = utcNowIso();
      const defaultLabel = replace
        ? `替换为 ${items.length} 门课程`
        : `批量添加 ${items.length} 门课程`;
      this.recordVersion(state, plan, source, label || defaultLabel);
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  async removeItem(
    clientId: string,
    planId: string,
    courseCode: string,
    seqCode: string,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    const identifier = `${courseCode}_${seqCode}`;
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      const remaining = plan.items.filter(
        (item) => !PlanStore.sameCourse(item, courseCode, seqCode),
      );
      if (remaining.length === plan.items.length) {
        throw new ItemNotFoundError(identifier);
      }
      plan.items = remaining;
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `移除课程 ${identifier}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  /** 原子批量删课；未匹配任何课程时抛 `ItemNotFoundError`（单次快照）。 */
  async removeItems(
    clientId: string,
    planId: string,
    identifiers: readonly (readonly [string, string])[],
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    const keys = new Set(
      identifiers.map(
        ([courseCode, seqCode]) => `${courseCode}\u0000${seqCode}`,
      ),
    );
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      const remaining = plan.items.filter(
        (item) => !keys.has(`${item.course_code}\u0000${item.seq_code}`),
      );
      const removed = plan.items.length - remaining.length;
      if (removed === 0) {
        throw new ItemNotFoundError("批量删除未匹配任何课程");
      }
      plan.items = remaining;
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `批量移除 ${removed} 门课程`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  /** 原子替换一门课程（保持位置，单次快照）。 */
  async replaceItem(
    clientId: string,
    planId: string,
    oldCourseCode: string,
    oldSeqCode: string,
    newItem: PlanItem,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    const oldIdentifier = `${oldCourseCode}_${oldSeqCode}`;
    const newIdentifier = `${newItem.course_code}_${newItem.seq_code}`;
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      const index = plan.items.findIndex((item) =>
        PlanStore.sameCourse(item, oldCourseCode, oldSeqCode),
      );
      if (index < 0) {
        throw new ItemNotFoundError(oldIdentifier);
      }
      if (
        plan.items.some(
          (item, position) =>
            position !== index &&
            PlanStore.sameCourse(
              item,
              newItem.course_code,
              newItem.seq_code,
            ),
        )
      ) {
        throw new DuplicateItemError(newIdentifier);
      }
      plan.items[index] = this.markConstant(state, plan.kind, newItem);
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `替换课程 ${oldIdentifier} → ${newIdentifier}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  async patchItem(
    clientId: string,
    planId: string,
    courseCode: string,
    seqCode: string,
    patch: {
      locked?: boolean | null;
      required?: boolean | null;
      forced?: boolean | null;
      prefab?: boolean | null;
    },
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    const identifier = `${courseCode}_${seqCode}`;
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      const item = plan.items.find((candidate) =>
        PlanStore.sameCourse(candidate, courseCode, seqCode),
      );
      if (!item) {
        throw new ItemNotFoundError(identifier);
      }
      if (patch.locked !== undefined && patch.locked !== null) {
        item.locked = patch.locked;
      }
      if (patch.required !== undefined && patch.required !== null) {
        item.required = patch.required;
      }
      if (patch.forced !== undefined && patch.forced !== null) {
        item.forced = patch.forced;
      }
      if (patch.prefab !== undefined && patch.prefab !== null) {
        item.prefab = patch.prefab;
      }
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `更新课程 ${identifier}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  // ── 类型、临时清理与恒定同步 ─────────────────────────────

  /** 删除所有临时方案及其版本历史；单次原子写，不动候选/恒定课表。 */
  async cleanupTemporaryPlans(
    clientId: string,
  ): Promise<{ deleted: number; plan_ids: string[] }> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const temporary = state.plans.filter(
        (plan) => plan.kind === "temporary",
      );
      if (temporary.length === 0) {
        return { deleted: 0, plan_ids: [] };
      }
      const ids = temporary.map((plan) => plan.id);
      state.plans = state.plans.filter((plan) => plan.kind !== "temporary");
      for (const id of ids) {
        delete state.history[id];
      }
      await this.saveUnlocked(clientId, state);
      return { deleted: ids.length, plan_ids: ids };
    });
  }

  /**
   * 只减不增更新恒定课表：仅移除给定键对应的课程。
   *
   * 不新增课程、不改动其它方案；无匹配课程时不写文件、不生成版本。
   */
  async removeConstantCourses(
    clientId: string,
    identifiers: readonly (readonly [string, string])[],
    source: PlanSource = "manual",
    label: string = "按教务课表更新恒定课表（只减不增）",
  ): Promise<ConstantRemovalResult> {
    const keys = new Set(
      identifiers.map(([courseCode, seqCode]) =>
        PlanStore.itemKey(courseCode, seqCode),
      ),
    );
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find(
        (candidate) => candidate.kind === "constant",
      );
      if (!plan || keys.size === 0) {
        return { removed: [], plan: plan ?? null };
      }
      const removed = plan.items.filter((item) =>
        keys.has(PlanStore.itemKey(item.course_code, item.seq_code)),
      );
      if (removed.length === 0) {
        return { removed: [], plan };
      }
      plan.items = plan.items.filter(
        (item) => !keys.has(PlanStore.itemKey(item.course_code, item.seq_code)),
      );
      plan.updated_at = utcNowIso();
      this.recordVersion(state, plan, source, label);
      await this.saveUnlocked(clientId, state);
      return { removed, plan };
    });
  }

  /** 修改方案类型；恒定课表不允许通过此方法改动。 */
  async setPlanKind(
    clientId: string,
    planId: string,
    kind: EditablePlanKind,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan | null> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        return null;
      }
      if (plan.kind === "constant") {
        throw new Error("恒定课表不可修改类型");
      }
      if (plan.kind === kind) {
        return plan;
      }
      plan.kind = kind;
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `修改课表类型为${kind === "temporary" ? "临时" : "候选"}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }

  // ── 设置 ─────────────────────────────────────────────────

  async getSettings(clientId: string): Promise<PlanSettings> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      return state.settings;
    });
  }

  async saveSettings(
    clientId: string,
    value: PlanSettings,
  ): Promise<PlanSettings> {
    const normalized = normalizePlanSettings(value);
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      state.settings = normalized;
      await this.saveUnlocked(clientId, state);
      return normalized;
    });
  }

  // ── 首次进入预置「当前课表」 ─────────────────────────────

  /**
   * 旧版「首次进入自动预置当前课表」行为已停用。
   *
   * 系统改为维护恒定课表，由前端在恒定课表为空时询问用户是否以教务
   * 已选课程建立。保留方法签名以兼容既有调用方与测试，不再写任何数据。
   */
  async ensureDefaultPlan(
    _clientId: string,
    _client: unknown,
    _deps: EnsureDefaultPlanDeps = {},
  ): Promise<[boolean, Plan | null]> {
    return [false, null];
  }

  // ── 版本历史 ─────────────────────────────────────────────

  /** 返回计划版本摘要列表（按时间倒序，最新在前）。 */
  async listVersions(
    clientId: string,
    planId: string,
  ): Promise<PlanVersionSummary[]> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      if (!state.plans.some((plan) => plan.id === planId)) {
        throw new PlanNotFoundError(planId);
      }
      const versions = state.history[planId] ?? [];
      return [...versions]
        .reverse()
        .map((version) => this.summarizeVersion(version));
    });
  }

  /** 返回单个版本的完整快照。 */
  async getVersion(
    clientId: string,
    planId: string,
    versionId: string,
  ): Promise<PlanVersionDetail> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      if (!state.plans.some((plan) => plan.id === planId)) {
        throw new PlanNotFoundError(planId);
      }
      const version = (state.history[planId] ?? []).find(
        (candidate) => candidate.version_id === versionId,
      );
      if (!version) {
        throw new VersionNotFoundError(versionId);
      }
      return version;
    });
  }

  /** 把计划恢复到指定版本；恢复本身生成一条新版本，避免历史断裂。 */
  async restoreVersion(
    clientId: string,
    planId: string,
    versionId: string,
    source: PlanSource = "manual",
    label: string = "",
  ): Promise<Plan> {
    return this.run(clientId, async () => {
      const state = await this.loadUnlocked(clientId);
      const plan = state.plans.find((candidate) => candidate.id === planId);
      if (!plan) {
        throw new PlanNotFoundError(planId);
      }
      const version = (state.history[planId] ?? []).find(
        (candidate) => candidate.version_id === versionId,
      );
      if (!version) {
        throw new VersionNotFoundError(versionId);
      }

      const snapshot = version.plan;
      plan.name = snapshot.name;
      plan.items = snapshot.items.map((item) => structuredClone(item));
      plan.updated_at = utcNowIso();
      this.recordVersion(
        state,
        plan,
        source,
        label || `回滚到版本 ${versionId.slice(0, 8)}`,
      );
      await this.saveUnlocked(clientId, state);
      return plan;
    });
  }
}

const store = new PlanStore();

/** 进程级单例（读取 `settings.planStoreDir`）。 */
export function getStore(): PlanStore {
  return store;
}
