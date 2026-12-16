/**
 * 恒定课表生命周期（任务 011）。
 *
 * 恒定课表是用户课表的基线：由教务已选课程建立，之后用户可像普通方案
 * 一样编辑，但 Agent 只读。教务课表变化时只做「只减不增」的更新：
 * 移除恒定课表中已不在教务已选课程里的课程，绝不新增或改动其它方案。
 *
 * 「本会话已忽略」状态只保存在 Node 服务进程内存，按 client 隔离；
 * 后端重启后自动恢复询问。课表抓取通过构造参数注入，测试用 mock。
 */

import type {
  ConstantMissingCourse,
  ConstantPlanBootstrapResult,
  ConstantPlanStatus,
  ConstantPlanSyncResult,
  PlanItem,
} from "../models/schemas.js";
import { errorMessage } from "../lib/errors.js";
import type { PlanStore } from "./store.js";

/** 需要登录教务才能建立/同步恒定课表。 */
export class ConstantLoginRequiredError extends Error {
  constructor() {
    super("未登录，无法访问教务课表");
    this.name = "ConstantLoginRequiredError";
  }
}

/** 教务课表获取失败，未写入任何数据。 */
export class ConstantScheduleError extends Error {
  constructor(detail: string) {
    super(`课表数据获取失败，教务系统暂时无法访问${detail ? `：${detail}` : ""}`);
    this.name = "ConstantScheduleError";
  }
}

export interface ConstantManagerOptions {
  store: PlanStore;
  /** 获取当前真实课表并转换为 `PlanItem`；由路由注入 `courseResolver.scheduleItems`。 */
  scheduleItems: (client: unknown) => Promise<PlanItem[]>;
}

function itemKey(item: Pick<PlanItem, "course_code" | "seq_code">): string {
  return `${item.course_code}\u0000${item.seq_code}`;
}

function uniqueItems(items: readonly PlanItem[]): PlanItem[] {
  const seen = new Set<string>();
  const result: PlanItem[] = [];
  for (const item of items) {
    const key = itemKey(item);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(structuredClone(item));
  }
  return result;
}

function missingOf(
  planItems: readonly PlanItem[],
  scheduleKeys: ReadonlySet<string>,
): ConstantMissingCourse[] {
  return planItems
    .filter((item) => !scheduleKeys.has(itemKey(item)))
    .map((item) => ({
      course_code: item.course_code,
      seq_code: item.seq_code,
      name: item.name,
    }));
}

export class ConstantManager {
  private readonly store: PlanStore;
  private readonly scheduleItems: (client: unknown) => Promise<PlanItem[]>;
  private readonly dismissedUpdates = new Set<string>();
  private readonly dismissedBootstrap = new Set<string>();

  constructor(options: ConstantManagerOptions) {
    this.store = options.store;
    this.scheduleItems = options.scheduleItems;
  }

  /**
   * 以当前教务已选课程建立（或填充为空）恒定课表。
   *
   * 幂等：已有非空恒定课表时原样返回；教务课表为空时不创建空表。
   */
  async bootstrap(
    clientId: string,
    client: unknown,
  ): Promise<ConstantPlanBootstrapResult> {
    if (client === null || client === undefined) {
      throw new ConstantLoginRequiredError();
    }

    const existing = await this.store.getConstantPlan(clientId);
    if (existing && existing.items.length > 0) {
      return { created: false, plan: existing };
    }

    let items: PlanItem[];
    try {
      items = await this.scheduleItems(client);
    } catch (error) {
      throw new ConstantScheduleError(errorMessage(error));
    }

    const unique = uniqueItems(items);
    if (unique.length === 0) {
      return { created: false, plan: existing };
    }

    const [created, plan] = await this.store.createConstantPlan(
      clientId,
      unique,
    );
    return { created, plan };
  }

  /**
   * 计算恒定课表状态：是否存在/为空、教务是否可用、缺失课程、
   * 本会话是否已忽略更新。
   */
  async status(
    clientId: string,
    client: unknown,
  ): Promise<ConstantPlanStatus> {
    const plan = await this.store.getConstantPlan(clientId);
    const exists = plan !== null;
    const empty = !plan || plan.items.length === 0;
    const scheduleAvailable = client !== null && client !== undefined;

    if (empty) {
      return {
        exists,
        needs_bootstrap:
          !this.dismissedBootstrap.has(clientId) && scheduleAvailable,
        schedule_available: scheduleAvailable,
        missing_from_schedule: [],
        dismissed: false,
      };
    }

    if (!scheduleAvailable) {
      return {
        exists,
        needs_bootstrap: false,
        schedule_available: false,
        missing_from_schedule: [],
        dismissed: this.dismissedUpdates.has(clientId),
      };
    }

    let scheduleItems: PlanItem[];
    try {
      scheduleItems = await this.scheduleItems(client);
    } catch {
      return {
        exists,
        needs_bootstrap: false,
        schedule_available: false,
        missing_from_schedule: [],
        dismissed: this.dismissedUpdates.has(clientId),
      };
    }

    const scheduleKeys = new Set(scheduleItems.map((item) => itemKey(item)));
    return {
      exists,
      needs_bootstrap: false,
      schedule_available: true,
      missing_from_schedule: missingOf(plan.items, scheduleKeys),
      dismissed: this.dismissedUpdates.has(clientId),
    };
  }

  /**
   * 只减不增同步：移除恒定课表中已不在教务已选课程里的课程。
   *
   * 教务抓取失败时抛错且不写数据；无缺失课程时不写文件。
   */
  async sync(
    clientId: string,
    client: unknown,
  ): Promise<ConstantPlanSyncResult> {
    if (client === null || client === undefined) {
      throw new ConstantLoginRequiredError();
    }

    const plan = await this.store.getConstantPlan(clientId);
    if (!plan) {
      return { removed: [], plan: null };
    }

    let scheduleItems: PlanItem[];
    try {
      scheduleItems = await this.scheduleItems(client);
    } catch (error) {
      throw new ConstantScheduleError(errorMessage(error));
    }

    const scheduleKeys = new Set(scheduleItems.map((item) => itemKey(item)));
    const missing = plan.items.filter(
      (item) => !scheduleKeys.has(itemKey(item)),
    );
    if (missing.length === 0) {
      return { removed: [], plan };
    }

    const result = await this.store.removeConstantCourses(
      clientId,
      missing.map((item) => [item.course_code, item.seq_code] as const),
    );
    return {
      removed: result.removed.map((item) => ({
        course_code: item.course_code,
        seq_code: item.seq_code,
        name: item.name,
      })),
      plan: result.plan,
    };
  }

  /** 本进程内本 client 忽略「恒定课表更新」询问。 */
  dismissUpdate(clientId: string): void {
    this.dismissedUpdates.add(clientId);
  }

  /** 本进程内本 client 忽略「以教务课表建立恒定课表」询问。 */
  dismissBootstrap(clientId: string): void {
    this.dismissedBootstrap.add(clientId);
  }

  /** 测试/诊断用：查看本会话是否已忽略更新。 */
  isUpdateDismissed(clientId: string): boolean {
    return this.dismissedUpdates.has(clientId);
  }

  /** 测试/诊断用：查看本会话是否已拒绝建立。 */
  isBootstrapDismissed(clientId: string): boolean {
    return this.dismissedBootstrap.has(clientId);
  }
}
