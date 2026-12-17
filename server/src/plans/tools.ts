/**
 * 通用工具服务层（移植自 `backend/plans/tools.py`，任务 006 s1）。
 *
 * 面向「查询 / 预览 / 批量操作 / 指标 / 优化 / 版本」的服务封装，不依赖
 * Fastify，供计划路由与后续 AI Agent 工具注册表（s9）共用。
 *
 * 约束：
 * - 只读写模拟课表与教务只读数据；不存在任何真实选课/抢课入口。
 * - 所有写操作走 `PlanStore`，不直接改文件；单次原子写生成版本快照。
 * - 不可选且未强制的加课请求抛 `IneligibleItemError`；`force` 只跳过资格判定，
 *   不跳过课程存在性校验。
 * - `source`/`label` 参数预留给 AI 写操作（s9），路由层保持默认 manual。
 *
 * 依赖（课程解析、课表获取、课程目录查询）通过构造参数注入，便于测试用
 * mock 替换，避免访问真实教务。
 */

import type {
  CleanupTemporaryResult,
  ConstantPlanBootstrapResult,
  ConstantPlanStatus,
  ConstantPlanSyncResult,
  CourseInfo,
  CourseQuery,
  EditablePlanKind,
  OptimizeConstraints,
  OptimizeRequest,
  OptimizeResult,
  Plan,
  PlanAnalysis,
  PlanItem,
  PlanItemAddRequest,
  PlanItemReplaceRequest,
  PlanMetrics,
  PlanPreviewResult,
  PlanSettings,
  PlanSummary,
  PlanVersionDetail,
  PlanVersionSummary,
  SelectPreflightItem,
  SelectPreflightResult,
} from "../models/schemas.js";
import { analyzePlan as runAnalysis } from "./analysis.js";
import { ConstantManager } from "./constant.js";
import {
  courseToItem,
  resolvePlanItem as defaultResolvePlanItem,
  scheduleItems as defaultScheduleItems,
} from "./courseResolver.js";
import { applyEligibility, evaluateItem } from "./eligibility.js";
import { computeMetrics } from "./metrics.js";
import { findConflicts, optimize } from "./optimizer.js";
import {
  fetchAvailableCourses as defaultFetchAvailableCourses,
  refreshEnrollments as defaultRefreshEnrollments,
  type EnrollmentTarget,
  type FetchAvailableCoursesOptions,
  type RefreshEnrollmentsOptions,
  type RefreshEnrollmentsResult,
  type ScraperClient,
} from "../scraper/courses.js";
import {
  courseCache as defaultCourseCache,
  type CourseCache,
  type EnrollmentPatch,
} from "../cache/cacheManager.js";
import { settings } from "../config.js";
import {
  type PlanSource,
  type PlanStore,
  DuplicateItemError,
  ItemNotFoundError,
  PlanNotFoundError,
} from "./store.js";

// ── 错误类型 ─────────────────────────────────────────────────

/** 需要已登录的教务会话才能解析课程。 */
export class LoginRequiredError extends Error {
  constructor(message = "未登录") {
    super(message);
    this.name = "LoginRequiredError";
  }
}

/** 课程号/课序号无法从教务数据解析。 */
export class CourseResolutionError extends Error {
  readonly identifier: string;

  constructor(identifier: string) {
    super(identifier);
    this.name = "CourseResolutionError";
    this.identifier = identifier;
  }
}

/**
 * 恒定课表/课程对 Agent 只读。
 *
 * 所有 `source="ai"` 的写路径在触碰恒定课表或标记为恒定的课程项时抛出，
 * 由 Agent 层转为可读的 `{ error }`，不产生未捕获异常。
 */
export class ConstantReadOnlyError extends Error {
  constructor(message = "恒定课表仅用户可编辑") {
    super(message);
    this.name = "ConstantReadOnlyError";
  }
}

/** 课程不可选且未强制加入。 */
export class IneligibleItemError extends Error {
  readonly ident: string;
  readonly reasons: string[];

  constructor(ident: string, reasons: readonly string[]) {
    const detail = reasons.join("；") || "不满足选课条件";
    super(
      `${ident} 不可选：${detail}` +
        "（自动判定为启发式，可能不准确；可使用 force 强制加入并自行判断）",
    );
    this.name = "IneligibleItemError";
    this.ident = ident;
    this.reasons = [...reasons];
  }
}

// ── 依赖类型 ─────────────────────────────────────────────────

export type ResolvePlanItemFn = (
  client: unknown,
  courseCode: string,
  seqCode: string,
) => Promise<PlanItem | null>;

export type ScheduleItemsFn = (client: unknown) => Promise<PlanItem[]>;

export type FetchAvailableCoursesFn = (
  client: unknown,
  options?: FetchAvailableCoursesOptions,
) => Promise<CourseInfo[]>;

/** 并发刷新已选人数的实现；默认走 `scraper/courses.ts` 的 `refreshEnrollments`。 */
export type RefreshEnrollmentsFn = (
  client: unknown,
  courses: EnrollmentTarget[],
  options?: RefreshEnrollmentsOptions,
) => Promise<RefreshEnrollmentsResult>;

export interface PlanToolsDeps {
  store: PlanStore;
  resolvePlanItem?: ResolvePlanItemFn;
  scheduleItems?: ScheduleItemsFn;
  fetchAvailableCourses?: FetchAvailableCoursesFn;
  /** 课程缓存；默认进程级 `courseCache`。 */
  courseCache?: CourseCache;
  /** 人数刷新实现；默认 scraper 的并发刷新。 */
  refreshEnrollments?: RefreshEnrollmentsFn;
  /** 恒定课表生命周期管理器；默认用 store + scheduleItems 创建。 */
  constantManager?: ConstantManager;
  logger?: { warn(message: string): void };
}

export interface WriteOptions {
  source?: PlanSource;
  label?: string;
  /** 新建方案的类型；默认 candidate。恒定课表不由此路径创建。 */
  kind?: EditablePlanKind;
}

// ── 内部帮助 ─────────────────────────────────────────────────

function identOf(courseCode: string, seqCode: string): string {
  return `${courseCode}/${seqCode}`;
}

function sameCourse(
  firstCode: string,
  firstSeq: string,
  secondCode: string,
  secondSeq: string,
): boolean {
  return firstCode === secondCode && firstSeq === secondSeq;
}

/** 统计一批课程项在指定节次集合上被占用的节次数。 */
function countPeriods(
  items: readonly PlanItem[],
  periods: readonly number[],
): number {
  const wanted = new Set(periods);
  let total = 0;
  for (const item of items) {
    for (const slot of item.time_slots) {
      for (
        let period = slot.start_period;
        period < slot.start_period + slot.duration;
        period += 1
      ) {
        if (wanted.has(period)) {
          total += 1;
        }
      }
    }
  }
  return total;
}

function slotEnd(slot: { start_period: number; duration: number }): number {
  return slot.start_period + slot.duration - 1;
}

function matchesQuery(course: CourseInfo, query: CourseQuery): boolean {
  if (query.weekdays && query.weekdays.length > 0) {
    const allowed = new Set(query.weekdays);
    if (!course.time_slots.some((slot) => allowed.has(slot.weekday))) {
      return false;
    }
  }

  if (query.slots.length > 0) {
    const selected = new Set(
      query.slots.map((cell) => `${cell.weekday}:${cell.period}`),
    );
    const fullyCovered = course.time_slots.every((slot) => {
      for (
        let period = slot.start_period;
        period <= slotEnd(slot);
        period += 1
      ) {
        if (!selected.has(`${slot.weekday}:${period}`)) {
          return false;
        }
      }
      return true;
    });
    if (!fullyCovered) {
      return false;
    }
  }

  if (query.period_from !== null || query.period_to !== null) {
    const low = query.period_from ?? 1;
    const high = query.period_to ?? 12;
    if (
      !course.time_slots.some(
        (slot) => slot.start_period <= high && slotEnd(slot) >= low,
      )
    ) {
      return false;
    }
  }

  if (query.min_credit !== null && course.credit < query.min_credit) {
    return false;
  }
  if (query.max_credit !== null && course.credit > query.max_credit) {
    return false;
  }
  if (query.only_available && course.remaining <= 0) {
    return false;
  }
  return true;
}

/** 紧凑摘要：只保留工具/Agent 需要的关键字段。 */
function compactCourse(course: CourseInfo): Record<string, unknown> {
  return {
    course_code: course.course_code,
    seq_code: course.seq_code,
    name: course.name,
    teachers: [...course.teachers],
    credit: course.credit,
    time_slots: course.time_slots.map((slot) => ({ ...slot })),
    campus: course.campus,
    classroom: course.classroom,
    department: course.department,
    course_category: course.course_category,
    course_category2: course.course_category2,
    restriction: course.restriction,
    selection_mode: course.selection_mode,
    week_desc: course.week_desc,
    capacity: course.capacity,
    enrolled: course.enrolled,
    remaining: course.remaining,
  };
}

function preflightEntry(
  item: PlanItem,
  reasons: readonly string[],
): SelectPreflightItem {
  return {
    course_code: item.course_code,
    seq_code: item.seq_code,
    name: item.name,
    reasons: [...reasons],
  };
}

// ── 服务类 ───────────────────────────────────────────────────

export class PlanTools {
  private readonly store: PlanStore;
  private readonly resolver: ResolvePlanItemFn;
  private readonly loadSchedule: ScheduleItemsFn;
  private readonly listCourses: FetchAvailableCoursesFn;
  private readonly cache: CourseCache;
  private readonly refreshEnrollmentData: RefreshEnrollmentsFn;
  private readonly constants: ConstantManager;

  constructor(deps: PlanToolsDeps) {
    this.store = deps.store;
    this.resolver =
      deps.resolvePlanItem ??
      ((client, courseCode, seqCode) =>
        defaultResolvePlanItem(
          client as ScraperClient,
          courseCode,
          seqCode,
        ));
    this.loadSchedule =
      deps.scheduleItems ??
      ((client) => defaultScheduleItems(client as ScraperClient));
    this.listCourses =
      deps.fetchAvailableCourses ??
      ((client, options) =>
        defaultFetchAvailableCourses(client as ScraperClient, options));
    this.cache = deps.courseCache ?? defaultCourseCache;
    this.refreshEnrollmentData =
      deps.refreshEnrollments ??
      ((client, courses, options) =>
        defaultRefreshEnrollments(
          client as ScraperClient,
          courses,
          options,
        ));
    this.constants =
      deps.constantManager ??
      new ConstantManager({ store: deps.store, scheduleItems: this.loadSchedule });
  }

  // ── 恒定只读守卫 ───────────────────────────────────────────

  /**
   * Agent 写权限统一守卫：
   * - 非 AI 来源直接放行；
   * - AI 不得写恒定课表；
   * - AI 不得写标记为恒定的课程项。
   */
  private assertAiCanWrite(
    plan: Plan,
    source: PlanSource,
    item?: PlanItem,
  ): void {
    if (source !== "ai") {
      return;
    }
    if (plan.kind === "constant") {
      throw new ConstantReadOnlyError("恒定课表仅用户可编辑");
    }
    if (item?.constant === true) {
      throw new ConstantReadOnlyError("恒定课程仅用户可编辑");
    }
  }

  private static itemKey(courseCode: string, seqCode: string): string {
    return `${courseCode}\u0000${seqCode}`;
  }

  /** 读取恒定课表当前课程键集合（AI 写入时用于识别恒定课程）。 */
  private async constantKeys(clientId: string): Promise<Set<string>> {
    const plan = await this.store.getConstantPlan(clientId);
    return new Set(
      (plan?.items ?? []).map((item) =>
        PlanTools.itemKey(item.course_code, item.seq_code),
      ),
    );
  }

  // ── 查询与预览 ─────────────────────────────────────────────

  /** 查询可选课程，叠加本地过滤与分页后返回紧凑摘要。 */
  async searchCourses(
    client: unknown,
    query: CourseQuery,
  ): Promise<Record<string, unknown>[]> {
    const courses = await this.listCourses(client, {
      mode: query.mode,
      filters: {
        keyword: query.keyword ?? undefined,
        teacher: query.teacher ?? undefined,
        campus: query.campus ?? undefined,
        department: query.department ?? undefined,
        course_category: query.course_category ?? undefined,
      },
    });
    const filtered = courses.filter((course) => matchesQuery(course, query));
    filtered.sort((a, b) => {
      if (a.course_code !== b.course_code) {
        return a.course_code < b.course_code ? -1 : 1;
      }
      if (a.seq_code !== b.seq_code) {
        return a.seq_code < b.seq_code ? -1 : 1;
      }
      return 0;
    });
    const window = filtered.slice(query.offset, query.offset + query.limit);
    return window.map((course) => compactCourse(course));
  }

  // ── 人数刷新与课程同步（任务 018）─────────────────────────

  /**
   * 读取某模式的已选人数新鲜度。
   *
   * `stale=true` 表示人数记录缺失、未知或早于 `settings.enrollmentStaleSeconds`
   * （默认 12 小时）；调用方应先刷新再下结论。
   */
  async enrollmentFreshness(mode = "free"): Promise<{
    enrollments_updated_at: number | null;
    stale: boolean;
  }> {
    const updatedAt = await this.cache.getEnrollmentsUpdatedAt(mode);
    const stale = await this.cache.isEnrollmentStale(
      mode,
      settings.enrollmentStaleSeconds,
    );
    return { enrollments_updated_at: updatedAt, stale };
  }

  /** 对给定课程并发刷新人数并写回缓存，返回裁剪摘要。 */
  private async refreshTargets(
    client: unknown,
    mode: string,
    targets: CourseInfo[],
  ): Promise<Record<string, unknown>> {
    if (targets.length === 0) {
      const freshness = await this.enrollmentFreshness(mode);
      return {
        mode,
        updated: 0,
        failed: 0,
        total: 0,
        updated_at: freshness.enrollments_updated_at,
        stale: freshness.stale,
      };
    }
    const result = await this.refreshEnrollmentData(
      client,
      targets,
      { concurrency: settings.enrollmentRefreshConcurrency },
    );
    if (result.updated > 0) {
      const patches: EnrollmentPatch[] = targets.map((course) => ({
        course_code: course.course_code,
        seq_code: course.seq_code,
        enrolled: course.enrolled,
      }));
      await this.cache.updateEnrollments(patches);
    }
    const freshness = await this.enrollmentFreshness(mode);
    return {
      mode,
      updated: result.updated,
      failed: result.failed,
      total: targets.length,
      updated_at: freshness.enrollments_updated_at,
      stale: freshness.stale,
    };
  }

  /**
   * 刷新已选人数（只读教务 `viewXkCount`，写回本地课程缓存）。
   *
   * `courseCodes` 为空时刷新该模式全部缓存课程；传入时只刷新匹配的课程
   * （支持 `课程号` 或 `课程号/课序号`）。返回裁剪摘要，不返回课程明细。
   */
  async refreshEnrollments(
    client: unknown,
    mode = "free",
    courseCodes: readonly string[] | null = null,
  ): Promise<Record<string, unknown>> {
    const cached = await this.cache.get(mode);
    if (cached === null) {
      const freshness = await this.enrollmentFreshness(mode);
      return {
        mode,
        updated: 0,
        failed: 0,
        total: 0,
        updated_at: freshness.enrollments_updated_at,
        stale: freshness.stale,
        message: "本地缓存中没有该模式的课程，请先调用 sync_courses 同步课程列表",
      };
    }
    let targets = cached;
    if (courseCodes !== null && courseCodes.length > 0) {
      const wanted = new Set(
        courseCodes.map((code) => code.trim()).filter(Boolean),
      );
      targets = cached.filter(
        (course) =>
          wanted.has(course.course_code) ||
          wanted.has(`${course.course_code}/${course.seq_code}`),
      );
    }
    return this.refreshTargets(client, mode, targets);
  }

  /**
   * 同步某模式的课程列表（只读课程列表接口），按需刷新全部已选人数。
   *
   * 结果只含计数与新鲜度摘要，不回传课程列表（避免把整张目录塞入上下文）。
   */
  async syncCourses(
    client: unknown,
    mode = "free",
    refresh = true,
  ): Promise<Record<string, unknown>> {
    const courses = await this.listCourses(client, {
      mode,
      refreshEnrollments: false,
    });
    if (refresh) {
      const summary = await this.refreshTargets(client, mode, courses);
      return { ...summary, total: courses.length };
    }
    const freshness = await this.enrollmentFreshness(mode);
    return {
      mode,
      updated: 0,
      failed: 0,
      total: courses.length,
      updated_at: freshness.enrollments_updated_at,
      stale: freshness.stale,
    };
  }

  /** 只读评估把 `item` 加入计划的影响，不写存储。 */
  previewAdd(
    plan: Plan,
    item: PlanItem,
    settings: PlanSettings,
  ): PlanPreviewResult {
    const [selectable, reasons] = evaluateItem(item, plan.items, settings);
    const ident = identOf(item.course_code, item.seq_code);
    const conflicts = findConflicts([...plan.items, item]).filter(
      (conflict) =>
        conflict.course_a === ident || conflict.course_b === ident,
    );
    return {
      selectable,
      reasons: [...reasons],
      conflicts,
      would_add: item,
      plan_metrics_after: computeMetrics([...plan.items, item]),
    };
  }

  /** 一键选课只读预检：不写计划，也不调用任何真实选课端点。 */
  async selectPreflight(
    clientId: string,
    planId: string,
    client: unknown | null,
  ): Promise<SelectPreflightResult> {
    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    if (client === null || client === undefined) {
      throw new LoginRequiredError("未登录，无法获取当前课表");
    }

    const current = await this.loadSchedule(client);
    const currentCodes = new Set(current.map((item) => item.course_code));
    const settings = await this.store.getSettings(clientId);

    const candidates: SelectPreflightItem[] = [];
    const skipped: SelectPreflightItem[] = [];
    const failed: SelectPreflightItem[] = [];
    const accepted: PlanItem[] = [];

    for (const item of plan.items) {
      if (currentCodes.has(item.course_code)) {
        skipped.push(
          preflightEntry(item, ["已在当前课表中，按课程号跳过"]),
        );
        continue;
      }

      // 与真实课表、已接受候选分别检测冲突与余量；接受者参与后续判定。
      const [selectable, reasons] = evaluateItem(
        item,
        [...current, ...accepted],
        settings,
      );
      if (!selectable) {
        failed.push(preflightEntry(item, reasons));
        continue;
      }
      candidates.push(preflightEntry(item, reasons));
      accepted.push(item);
    }

    return { candidates, skipped, failed };
  }

  // ── 批量写操作 ─────────────────────────────────────────────

  /**
   * 批量加课；`replace=true` 时用该列表替换计划内全部课程。
   *
   * 先完成全部解析与资格校验，再由 store 单次原子写入并生成一条版本快照。
   */
  async addItems(
    clientId: string,
    planId: string,
    requests: readonly PlanItemAddRequest[],
    options: WriteOptions & {
      replace?: boolean;
      client?: unknown | null;
    } = {},
  ): Promise<Plan> {
    const replace = options.replace ?? false;
    const client = options.client ?? null;
    const source = options.source ?? "manual";
    const label = options.label ?? "";

    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    this.assertAiCanWrite(plan, source);
    if (source === "ai" && replace && plan.items.some((item) => item.constant)) {
      throw new ConstantReadOnlyError(
        "计划中存在恒定课程，不能整体替换；恒定课程仅用户可编辑",
      );
    }
    if (client === null || client === undefined) {
      throw new LoginRequiredError("未登录，无法解析课程");
    }

    const settings = await this.store.getSettings(clientId);
    const constantKeys =
      source === "ai" ? await this.constantKeys(clientId) : new Set<string>();
    const resolved: PlanItem[] = [];

    for (const request of requests) {
      if (
        resolved.some((existing) =>
          sameCourse(
            request.course_code,
            request.seq_code,
            existing.course_code,
            existing.seq_code,
          ),
        )
      ) {
        throw new DuplicateItemError(
          identOf(request.course_code, request.seq_code),
        );
      }
      if (
        !replace &&
        plan.items.some((existing) =>
          sameCourse(
            request.course_code,
            request.seq_code,
            existing.course_code,
            existing.seq_code,
          ),
        )
      ) {
        throw new DuplicateItemError(
          identOf(request.course_code, request.seq_code),
        );
      }

      const item = await this.resolver(
        client,
        request.course_code,
        request.seq_code,
      );
      if (item === null) {
        throw new CourseResolutionError(
          identOf(request.course_code, request.seq_code),
        );
      }
      if (
        source === "ai" &&
        (item.constant ||
          constantKeys.has(
            PlanTools.itemKey(item.course_code, item.seq_code),
          ))
      ) {
        throw new ConstantReadOnlyError(
          `课程 ${identOf(item.course_code, item.seq_code)} 属于恒定课表，恒定课程仅用户可编辑`,
        );
      }

      const base = replace ? [] : plan.items;
      const [selectable, reasons] = evaluateItem(
        item,
        [...base, ...resolved],
        settings,
      );
      item.selectable = selectable;
      item.select_reasons = [...reasons];
      item.forced = request.force;
      if (!selectable && !request.force) {
        throw new IneligibleItemError(
          identOf(item.course_code, item.seq_code),
          reasons,
        );
      }
      resolved.push(item);
    }

    return this.store.addItems(
      clientId,
      planId,
      resolved,
      replace,
      source,
      label,
    );
  }

  /** 批量删课；不存在的条目跳过，全部不存在时抛 `ItemNotFoundError`。 */
  async removeItems(
    clientId: string,
    planId: string,
    identifiers: readonly (readonly [string, string])[],
    options: WriteOptions = {},
  ): Promise<Plan> {
    const source = options.source ?? "manual";
    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    this.assertAiCanWrite(plan, source);

    const matched = identifiers.filter(([courseCode, seqCode]) =>
      plan.items.some((item) =>
        sameCourse(courseCode, seqCode, item.course_code, item.seq_code),
      ),
    );
    if (matched.length === 0) {
      throw new ItemNotFoundError("批量删除未匹配任何课程");
    }
    if (source === "ai") {
      const blocked = plan.items.find(
        (item) =>
          item.constant &&
          matched.some(([courseCode, seqCode]) =>
            sameCourse(
              courseCode,
              seqCode,
              item.course_code,
              item.seq_code,
            ),
          ),
      );
      if (blocked !== undefined) {
        throw new ConstantReadOnlyError(
          `课程 ${identOf(blocked.course_code, blocked.seq_code)} 属于恒定课程，仅用户可编辑`,
        );
      }
    }
    return this.store.removeItems(
      clientId,
      planId,
      matched,
      source,
      options.label ?? "",
    );
  }

  /** 用一门新课程原子替换计划内的指定课程（单次版本快照）。 */
  async replaceItem(
    clientId: string,
    planId: string,
    oldCourseCode: string,
    oldSeqCode: string,
    request: PlanItemReplaceRequest,
    options: WriteOptions & { client?: unknown | null } = {},
  ): Promise<Plan> {
    const client = options.client ?? null;
    const source = options.source ?? "manual";
    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    this.assertAiCanWrite(plan, source);

    const oldItem = plan.items.find((item) =>
      sameCourse(oldCourseCode, oldSeqCode, item.course_code, item.seq_code),
    );
    if (oldItem === undefined) {
      throw new ItemNotFoundError(identOf(oldCourseCode, oldSeqCode));
    }
    this.assertAiCanWrite(plan, source, oldItem);
    if (client === null || client === undefined) {
      throw new LoginRequiredError("未登录，无法解析课程");
    }
    const constantKeys =
      source === "ai" ? await this.constantKeys(clientId) : new Set<string>();

    if (
      plan.items.some(
        (item) =>
          item !== oldItem &&
          sameCourse(
            request.new_course_code,
            request.new_seq_code,
            item.course_code,
            item.seq_code,
          ),
      )
    ) {
      throw new DuplicateItemError(
        identOf(request.new_course_code, request.new_seq_code),
      );
    }

    const newItem = await this.resolver(
      client,
      request.new_course_code,
      request.new_seq_code,
    );
    if (newItem === null) {
      throw new CourseResolutionError(
        identOf(request.new_course_code, request.new_seq_code),
      );
    }
    if (
      source === "ai" &&
      (newItem.constant ||
        constantKeys.has(PlanTools.itemKey(newItem.course_code, newItem.seq_code)))
    ) {
      throw new ConstantReadOnlyError(
        `课程 ${identOf(newItem.course_code, newItem.seq_code)} 属于恒定课表，恒定课程仅用户可编辑`,
      );
    }

    const settings = await this.store.getSettings(clientId);
    const others = plan.items.filter((item) => item !== oldItem);
    const [selectable, reasons] = evaluateItem(newItem, others, settings);
    newItem.selectable = selectable;
    newItem.select_reasons = [...reasons];
    newItem.forced = request.force;
    if (!selectable && !request.force) {
      throw new IneligibleItemError(
        identOf(newItem.course_code, newItem.seq_code),
        reasons,
      );
    }

    return this.store.replaceItem(
      clientId,
      planId,
      oldCourseCode,
      oldSeqCode,
      newItem,
      source,
      options.label ?? "",
    );
  }

  /** 更新单个课程项的锁定/必选/强制/预制状态（生成版本快照）。 */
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
    options: WriteOptions = {},
  ): Promise<Plan> {
    const source = options.source ?? "manual";
    if (source === "ai") {
      const plan = await this.store.getPlan(clientId, planId);
      if (plan === null) {
        throw new PlanNotFoundError(planId);
      }
      this.assertAiCanWrite(plan, source);
      const item = plan.items.find((candidate) =>
        sameCourse(courseCode, seqCode, candidate.course_code, candidate.seq_code),
      );
      if (item === undefined) {
        throw new ItemNotFoundError(identOf(courseCode, seqCode));
      }
      this.assertAiCanWrite(plan, source, item);
    }
    return this.store.patchItem(
      clientId,
      planId,
      courseCode,
      seqCode,
      patch,
      source,
      options.label ?? "",
    );
  }

  // ── 计划查询 / 分析 / 指标 / 优化 ──────────────────────────

  listPlans(clientId: string): Promise<PlanSummary[]> {
    return this.store.listPlans(clientId);
  }

  getPlan(clientId: string, planId: string): Promise<Plan | null> {
    return this.store.getPlan(clientId, planId);
  }

  // ── 恒定课表 / 临时清理 / 类型修改 ─────────────────────────

  getConstantSummary(clientId: string): Promise<PlanSummary | null> {
    return this.store.getConstantSummary(clientId);
  }

  constantStatus(
    clientId: string,
    client: unknown | null,
  ): Promise<ConstantPlanStatus> {
    return this.constants.status(clientId, client);
  }

  bootstrapConstant(
    clientId: string,
    client: unknown | null,
  ): Promise<ConstantPlanBootstrapResult> {
    return this.constants.bootstrap(clientId, client);
  }

  syncConstant(
    clientId: string,
    client: unknown | null,
  ): Promise<ConstantPlanSyncResult> {
    return this.constants.sync(clientId, client);
  }

  /** 删除所有临时方案及其历史（只删 `kind=temporary`）。 */
  cleanupTemporaryPlans(clientId: string): Promise<CleanupTemporaryResult> {
    return this.store.cleanupTemporaryPlans(clientId);
  }

  /** 修改方案类型（仅临时⇄候选）；Agent 同样不得修改恒定课表。 */
  async setPlanKind(
    clientId: string,
    planId: string,
    kind: EditablePlanKind,
    options: WriteOptions = {},
  ): Promise<Plan | null> {
    const source = options.source ?? "manual";
    if (source === "ai") {
      const plan = await this.store.getPlan(clientId, planId);
      if (plan !== null) {
        this.assertAiCanWrite(plan, source);
      }
    }
    return this.store.setPlanKind(
      clientId,
      planId,
      kind,
      source,
      options.label ?? "",
    );
  }

  createPlan(
    clientId: string,
    name: string,
    items: readonly PlanItem[] = [],
    options: WriteOptions = {},
  ): Promise<Plan> {
    return this.store.createPlan(
      clientId,
      name,
      items,
      options.source ?? "manual",
      options.label ?? "",
      options.kind ?? "candidate",
    );
  }

  async duplicatePlan(
    clientId: string,
    planId: string,
    options: WriteOptions = {},
  ): Promise<Plan | null> {
    const source = options.source ?? "manual";
    if (source === "ai") {
      const plan = await this.store.getPlan(clientId, planId);
      if (plan !== null) {
        this.assertAiCanWrite(plan, source);
      }
    }
    return this.store.duplicatePlan(
      clientId,
      planId,
      source,
      options.label ?? "",
    );
  }

  /** 按当前设置重算资格后返回计划指标。 */
  async planMetrics(
    clientId: string,
    planId: string,
    week?: number | null,
  ): Promise<PlanMetrics> {
    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    const settings = await this.store.getSettings(clientId);
    applyEligibility(plan.items, settings);
    return computeMetrics(plan.items, week);
  }

  /** 对计划做确定性分析（分片让出事件循环，不阻塞其它请求）。 */
  async analyzePlan(
    clientId: string,
    planId: string,
    iterations: number,
  ): Promise<PlanAnalysis> {
    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    const settings = await this.store.getSettings(clientId);
    return runAnalysis(plan, settings, iterations);
  }

  /**
   * 从可选课程目录取候选并做通用约束优化。
   *
   * `apply=true` 且结果可行时，用 store 的版本化写入整体替换计划课程
   * （单次原子快照，可回滚）；不可行或无选中课程时不写回并说明原因。
   * 写回保留计划内 `locked/required/forced` 课程并计入约束占用；候选先经
   * 资格判定，不可选课程不参与优化。
   */
  async optimizePlan(
    clientId: string,
    planId: string,
    options: OptimizeRequest,
    writeOptions: WriteOptions & { client?: unknown | null } = {},
  ): Promise<OptimizeResult> {
    const client = writeOptions.client ?? null;
    const source = writeOptions.source ?? "manual";
    const label = writeOptions.label ?? "优化写回计划";

    const plan = await this.store.getPlan(clientId, planId);
    if (plan === null) {
      throw new PlanNotFoundError(planId);
    }
    this.assertAiCanWrite(plan, source);
    if (client === null || client === undefined) {
      throw new LoginRequiredError("未登录，无法获取候选课程");
    }

    const planSettings = await this.store.getSettings(clientId);
    const pinned = plan.items.filter(
      (item) => item.locked || item.required || item.forced || item.constant,
    );
    const pinnedIds = new Set(
      pinned.map((item) => identOf(item.course_code, item.seq_code)),
    );

    const courses = await this.listCourses(client, { mode: "free" });
    const candidates: PlanItem[] = [];
    let skippedIneligible = 0;
    for (const course of courses) {
      if (course.remaining <= 0) {
        continue;
      }
      const item = courseToItem(course);
      if (pinnedIds.has(identOf(item.course_code, item.seq_code))) {
        continue;
      }
      // 候选必须通过当前资格判定（针对保留课程与用户专业）。
      const [selectable] = evaluateItem(item, pinned, planSettings);
      if (!selectable) {
        skippedIneligible += 1;
        continue;
      }
      candidates.push(item);
    }
    candidates.sort((a, b) => {
      if (a.course_code !== b.course_code) {
        return a.course_code < b.course_code ? -1 : 1;
      }
      if (a.seq_code !== b.seq_code) {
        return a.seq_code < b.seq_code ? -1 : 1;
      }
      return 0;
    });
    const limited = candidates.slice(0, options.candidate_limit);

    const constraints: OptimizeConstraints = structuredClone(options.constraints);
    const notes: string[] = [];
    if (pinned.length > 0) {
      const pinnedEarly = countPeriods(pinned, [1, 2]);
      const pinnedLate = countPeriods(pinned, [9, 10, 11, 12]);
      const pinnedCredit = pinned.reduce((total, item) => total + item.credit, 0);
      if (constraints.max_early !== null) {
        constraints.max_early = Math.max(0, constraints.max_early - pinnedEarly);
      }
      if (constraints.max_late !== null) {
        constraints.max_late = Math.max(0, constraints.max_late - pinnedLate);
      }
      if (constraints.min_credit !== null) {
        constraints.min_credit = Math.max(0.0, constraints.min_credit - pinnedCredit);
      }
      if (constraints.max_credit !== null) {
        constraints.max_credit = Math.max(0.0, constraints.max_credit - pinnedCredit);
      }
      notes.push(
        `保留锁定/必选/强制课程 ${pinned.length} 门（不从优化候选中移除）`,
      );
    }
    const constantPinned = pinned.filter((item) => item.constant);
    if (constantPinned.length > 0) {
      notes.push(`保留恒定课程 ${constantPinned.length} 门（恒定课程不可修改）`);
    }
    if (skippedIneligible) {
      notes.push(`已排除 ${skippedIneligible} 门资格不符的候选课程`);
    }

    const result = optimize(limited, constraints);
    const mergedNotes = [...result.notes, ...notes];
    let selected = [...result.selected];
    if (pinned.length > 0) {
      selected = [
        ...pinned,
        ...selected.filter(
          (item) => !pinnedIds.has(identOf(item.course_code, item.seq_code)),
        ),
      ];
    }

    if (!options.apply) {
      return { ...result, applied: false, selected, notes: mergedNotes };
    }

    if (!result.feasible) {
      mergedNotes.push("结果不满足全部硬约束，未写回计划");
      return { ...result, applied: false, selected, notes: mergedNotes };
    }
    if (selected.length === 0) {
      mergedNotes.push("没有可写回的课程，未修改计划");
      return { ...result, applied: false, selected, notes: mergedNotes };
    }

    await this.store.addItems(
      clientId,
      planId,
      selected,
      true,
      source,
      label,
    );
    mergedNotes.push(
      "已按优化结果版本化写入计划（可回滚；锁定/必选/强制课程已保留）",
    );
    return { ...result, applied: true, selected, notes: mergedNotes };
  }

  // ── 版本历史 ───────────────────────────────────────────────

  listVersions(
    clientId: string,
    planId: string,
  ): Promise<PlanVersionSummary[]> {
    return this.store.listVersions(clientId, planId);
  }

  getVersion(
    clientId: string,
    planId: string,
    versionId: string,
  ): Promise<PlanVersionDetail> {
    return this.store.getVersion(clientId, planId, versionId);
  }

  async restoreVersion(
    clientId: string,
    planId: string,
    versionId: string,
    options: WriteOptions = {},
  ): Promise<Plan> {
    const source = options.source ?? "manual";
    if (source === "ai") {
      const plan = await this.store.getPlan(clientId, planId);
      if (plan === null) {
        throw new PlanNotFoundError(planId);
      }
      this.assertAiCanWrite(plan, source);
      const version = await this.store.getVersion(
        clientId,
        planId,
        versionId,
      );
      if (
        plan.items.some((item) => item.constant) ||
        version.plan.items.some((item) => item.constant)
      ) {
        throw new ConstantReadOnlyError(
          "回滚涉及恒定课程，恒定课程仅用户可编辑",
        );
      }
    }
    return this.store.restoreVersion(
      clientId,
      planId,
      versionId,
      source,
      options.label ?? "",
    );
  }
}
