/**
 * AI Agent 循环（任务 012 s9），移植自原 Python `ai/agent.py`。
 *
 * 职责：
 *
 * - 以 OpenAI 兼容协议调用当前启用上游的 `/chat/completions`，仅使用原生
 *   tools 与流式响应；上游不支持 tools 时明确报错，不降级为 JSON 模式。
 * - 维护按 `(client_id, conversation_id)` 隔离的内存会话：消息、当前计划、
 *   pending 问题、最近工具结果；提供重置。
 * - 工具注册表为硬编码白名单，只含课程检索、模拟计划、分析/指标/优化、版本、
 *   教师评价库查询与 `ask_user`；不含任何真实选课/抢课能力（模块加载时自检）。
 * - `ask_user` 暂停：保存 pending tool_call 与会话，发出 `ask_user` 事件后结束
 *   本次流；answer 端点恢复循环。重复/并发回答抛 409。
 * - 工具结果超过 `MAX_TOOL_RESULT_CHARS` 时截断说明；工具轮次与对话历史均不设
 *   人为上限，由上游模型自身的上下文窗口自然约束。
 * - 上游未配置/未启用/不支持 tools/401/429/超时 → 可读的 `AgentError`；错误
 *   信息与日志不包含 API Key。
 *
 * 事件字典格式：`{ event: <name>, data: {...} }`，由 `routers/ai.ts` 序列化为
 * SSE。事件类型：`start`、`delta`、`tool_call`、`tool_result`、`ask_user`、
 * `done`、`error`。
 */

import { randomUUID } from "node:crypto";

import { z } from "zod";

import { settings } from "../config.js";
import type { JsonObject, RatingsData } from "../ratings/loader.js";
import { asInteger, asNumber, asObject, listLength } from "../ratings/loader.js";
import { matchCourse } from "../ratings/matcher.js";
import { normCourseName, normalizeName } from "../ratings/normalize.js";
import { getStore as getRatingsStore } from "../ratings/store.js";
import { buildSystemPrompt } from "./prompt.js";
import {
  ActiveProvider,
  getActiveProvider,
  isExplicitToolsUnsupported,
  type ProviderStoreOptions,
} from "./providers.js";
import { CryptoError } from "./crypto.js";
import {
  courseQuerySchema,
  optimizeConstraintsSchema,
  optimizeRequestSchema,
  planItemAddRequestSchema,
  planItemReplaceRequestSchema,
  type CourseQuery,
  type OptimizeConstraints,
  type OptimizeRequest,
  type Plan,
  type PlanAnalysis,
  type PlanItem,
  type PlanItemAddRequest,
  type PlanMetrics,
  type PlanSettings,
} from "../models/schemas.js";
import {
  PlanTools,
  ConstantReadOnlyError,
  CourseResolutionError,
  IneligibleItemError,
  LoginRequiredError,
  type ResolvePlanItemFn,
} from "../plans/tools.js";
import {
  DuplicateItemError,
  ItemNotFoundError,
  PlanNotFoundError,
  VersionNotFoundError,
  getStore as getPlanStore,
  type PlanSource,
  type PlanStore,
} from "../plans/store.js";
import { resolvePlanItem as defaultResolvePlanItem } from "../plans/courseResolver.js";
import { SseParser } from "../lib/sse.js";
import { errorMessage } from "../lib/errors.js";

// ── 常量 ─────────────────────────────────────────────────────

/** 单个工具结果写入上下文的最大字符数；超出时改为截断说明。 */
export const MAX_TOOL_RESULT_CHARS = 8000;
/** 课程检索结果回传给模型的最大条数。 */
export const MAX_SEARCH_RESULTS = 30;
/** 评价搜索/教师课程列表回传给模型的最大条数。 */
export const MAX_RATING_RESULTS = 20;
/** 单个评价档案随工具返回的最近评价条数。 */
export const MAX_RATING_DETAIL_EVALS = 10;
/** 单条评价正文回传给模型的最大字符数。 */
export const MAX_REVIEW_CHARS = 300;
/** 事件中回显的工具结果最大字符数。 */
export const MAX_EVENT_RESULT_CHARS = 4000;
/** 会话中保留的最近工具结果条数。 */
export const MAX_RECENT_TOOL_RESULTS = 10;
/** 上游请求超时（秒）。 */
export const REQUEST_TIMEOUT = 60;
/** 上游连接超时（秒）。 */
export const CONNECT_TIMEOUT = 10;

// ── 异常 ─────────────────────────────────────────────────────

/** 可安全展示给前端的 Agent 错误（不包含 Key、堆栈）。 */
export class AgentError extends Error {
  readonly status_code: number;

  constructor(message: string, status_code = 400) {
    super(message);
    this.name = "AgentError";
    this.status_code = status_code;
  }

  get messageSafe(): string {
    return this.message;
  }
}

export class AgentConversationNotFound extends AgentError {
  constructor(message = "会话不存在或已重置") {
    super(message, 404);
    this.name = "AgentConversationNotFound";
  }
}

export class AgentConversationConflict extends AgentError {
  constructor(message: string) {
    super(message, 409);
    this.name = "AgentConversationConflict";
  }
}

export class AgentUpstreamError extends AgentError {
  constructor(message: string) {
    super(message, 502);
    this.name = "AgentUpstreamError";
  }
}

// ── 数据契约 ─────────────────────────────────────────────────

/** `ask_user` 的回答：选项、自由文本或「聊聊这一点」。 */
export const askUserAnswerSchema = z.object({
  option_ids: z.array(z.string()).default(() => []),
  text: z.string().max(4000).default(""),
  discuss: z.boolean().default(false),
});
export type AskUserAnswer = z.infer<typeof askUserAnswerSchema>;

export interface AskOption {
  id: string;
  label: string;
  description: string;
}

/** 一次待回答的 ask_user 调用（含同批尚未执行的后续 tool_calls）。 */
export interface PendingQuestion {
  tool_call_id: string;
  question: string;
  options: AskOption[];
  allow_multiple: boolean;
  context: string;
  followups: ToolCall[];
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

/** 一个内存会话。 */
export class Conversation {
  client_id: string;
  conversation_id: string;
  messages: ChatMessage[] = [];
  active_plan_id: string | null = null;
  /** 会话开始时按 client_id 注入的系统提示词（含基本要求）；空时回退配置默认。 */
  system_prompt = "";
  pending: PendingQuestion | null = null;
  recent_tool_results: Array<{ name: string; result: unknown }> = [];
  updated_at: number = Date.now() / 1000;

  constructor(client_id: string, conversation_id: string) {
    this.client_id = client_id;
    this.conversation_id = conversation_id;
  }
}

// (client_id, conversation_id) → Conversation
const sessions = new Map<string, Conversation>();

function sessionKey(clientId: string, conversationId: string): string {
  return `${clientId}\u0000${conversationId}`;
}

export function getConversation(
  clientId: string,
  conversationId: string,
): Conversation | null {
  return sessions.get(sessionKey(clientId, conversationId)) ?? null;
}

/** 清空会话（含 pending 问题）；返回是否存在。 */
export function resetConversation(
  clientId: string,
  conversationId: string,
): boolean {
  return sessions.delete(sessionKey(clientId, conversationId));
}

/** 清空全部会话（测试用）。 */
export function clearAllConversations(): void {
  sessions.clear();
}

/** 开始新一轮对话前校验状态；存在 pending 问题时抛 409。 */
export function prepareChat(
  clientId: string,
  conversationId: string,
): Conversation {
  const key = sessionKey(clientId, conversationId);
  let conversation = sessions.get(key);
  if (conversation === undefined) {
    conversation = new Conversation(clientId, conversationId);
    sessions.set(key, conversation);
  }
  if (conversation.pending !== null) {
    throw new AgentConversationConflict(
      "当前会话有待回答的问题，请先回答或选择「聊聊这一点」",
    );
  }
  conversation.updated_at = Date.now() / 1000;
  return conversation;
}

/**
 * 原子地消费 pending 问题；不存在抛 404，重复/并发回答抛 409。
 *
 * 检查与清除之间没有 `await`，事件循环内原子。
 */
export async function prepareAnswer(
  clientId: string,
  conversationId: string,
): Promise<[Conversation, PendingQuestion]> {
  const conversation = sessions.get(sessionKey(clientId, conversationId));
  if (conversation === undefined) {
    throw new AgentConversationNotFound();
  }
  const pending = conversation.pending;
  if (pending === null) {
    throw new AgentConversationConflict(
      "当前没有待回答的问题（可能已被回答）",
    );
  }
  conversation.pending = null;
  conversation.updated_at = Date.now() / 1000;
  return [conversation, pending];
}

// ── 工具注册表 ───────────────────────────────────────────────

type JsonSchema = Record<string, unknown>;

function obj(
  properties: Record<string, JsonSchema>,
  required?: string[],
): JsonSchema {
  const schema: JsonSchema = { type: "object", properties };
  if (required && required.length > 0) {
    schema.required = required;
  }
  return schema;
}

const STR: JsonSchema = { type: "string" };
const INT: JsonSchema = { type: "integer" };
const BOOL: JsonSchema = { type: "boolean" };
const NUM: JsonSchema = { type: "number" };

const ITEM_SCHEMA = obj(
  {
    course_code: STR,
    seq_code: STR,
    force: BOOL,
  },
  ["course_code"],
);

const CONSTRAINTS_SCHEMA = obj({
  forbidden_periods: {
    type: "object",
    additionalProperties: { type: "array", items: INT },
  },
  max_early: INT,
  max_late: INT,
  min_credit: NUM,
  max_credit: NUM,
  preferred_categories: { type: "array", items: STR },
  preferred_keywords: { type: "array", items: STR },
  weights: { type: "object", additionalProperties: NUM },
});

const ASK_OPTIONS_SCHEMA = {
  type: "array",
  items: obj({ id: STR, label: STR, description: STR }, ["id", "label"]),
};

export interface ToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
}

function tool(
  name: string,
  description: string,
  parameters: JsonSchema,
): ToolSpec {
  return { type: "function", function: { name, description, parameters } };
}

// 工具白名单：只涉及检索、模拟计划、分析/优化、版本与 ask_user。
// 禁止出现真实选课/抢课端点（见模块自检）。
export const TOOL_SPECS: readonly ToolSpec[] = Object.freeze([
  tool(
    "search_courses",
    "检索可选课程目录（只读）。可按关键词、教师、校区、院系、类别、星期、" +
      "节次范围、课程位置、学分、余量过滤。返回紧凑课程摘要，不含评价；需要评分、" +
      "点名或给分信息时，另行调用 search_teacher_ratings、get_teacher_rating、" +
      "get_course_ratings 或 search_reviews。需已登录教务系统。" +
      "结果附带 enrollments_updated_at 与 stale；stale=true 表示人数记录超过 " +
      "12 小时或未知，应先调用 refresh_enrollments 刷新。",
    obj({
      keyword: STR,
      mode: STR,
      campus: STR,
      department: STR,
      course_category: STR,
      teacher: STR,
      weekdays: { type: "array", items: INT },
      slots: {
        // 每项为 (weekday, period) 格子；课程所有上课时间都必须落在这些格子内（完全落在，不能超出）。
        type: "array",
        items: obj({ weekday: INT, period: INT }, ["weekday", "period"]),
      },
      period_from: INT,
      period_to: INT,
      min_credit: NUM,
      max_credit: NUM,
      only_available: BOOL,
      limit: INT,
      offset: INT,
    }),
  ),
  tool(
    "refresh_enrollments",
    "刷新课程已选人数（只读教务人数接口并写回本地缓存，不执行任何真实选课/抢课）。" +
      "可选 course_codes（最多 500 个课程号，也接受 课程号/课序号）；" +
      "不传则刷新当前模式全部缓存课程，需要先通过 sync_courses 或 search_courses 建立缓存。" +
      "课程人数记录超过 12 小时（stale=true）或未知时，应先调用本工具刷新；" +
      "不要用过期数据下结论。",
    obj({
      course_codes: { type: "array", items: STR, maxItems: 500 },
      mode: STR,
    }),
  ),
  tool(
    "sync_courses",
    "同步教务可选课程列表（只读课程列表接口）并按需刷新全部已选人数，结果写入本地缓存；" +
      "只返回计数与新鲜度摘要，不回传全部课程。mode 可选 free/plan/depart/school（默认 free），" +
      "refresh_enrollments 默认 true。课程人数记录超过 12 小时（stale=true）或未知时，" +
      "应先调用刷新工具；不要用过期数据下结论。不执行任何真实选课/抢课。",
    obj({ mode: STR, refresh_enrollments: BOOL }),
  ),
  tool(
    "get_course_detail",
    "查询单门课程（课程号 + 课序号）的详细信息（只读）。需已登录教务系统。",
    obj({ course_code: STR, seq_code: STR }, ["course_code"]),
  ),
  tool(
    "search_teacher_ratings",
    "在教师评价库中按教师姓名或学院关键词搜索（只读）。返回教师均分、" +
      "评价数、点名/给分/考核分布；需要给分或点名偏好时使用。" +
      "数据未导入时返回可读错误。",
    obj({ keyword: STR, limit: INT }, ["keyword"]),
  ),
  tool(
    "get_teacher_rating",
    "查询单个教师的评价档案与最近评价正文（只读）。name 为教师姓名，" +
      "college 可指定标准学院以消歧。数据未导入时返回可读错误。",
    obj({ name: STR, college: STR }, ["name"]),
  ),
  tool(
    "get_course_ratings",
    "查询课程评价（只读）。返回课程均分、评价数、任课教师与最近评价；" +
      "teacher 可缩小到某位教师。课程只展示给分与考核，不展示考勤频率。" +
      "数据未导入时返回可读错误。",
    obj({ course_name: STR, teacher: STR }, ["course_name"]),
  ),
  tool(
    "search_reviews",
    "在脱敏评价正文中检索关键词（只读），可按教师或课程过滤；" +
      "返回命中的评价条目。数据未导入时返回可读错误。",
    obj({ keyword: STR, teacher: STR, course: STR, limit: INT }, ["keyword"]),
  ),
  tool("plan_list", "列出当前用户的全部模拟计划（只读）。", obj({})),
  tool(
    "plan_create",
    "新建一个空白的临时模拟计划并设为当前计划；会自动带入恒定课程（对 Agent 只读）。",
    obj({ name: STR }, ["name"]),
  ),
  tool(
    "plan_duplicate",
    "复制指定模拟计划为副本，并设为当前计划。",
    obj({ plan_id: STR }, ["plan_id"]),
  ),
  tool(
    "plan_rename",
    "重命名指定模拟计划。",
    obj({ plan_id: STR, name: STR }, ["plan_id", "name"]),
  ),
  tool(
    "plan_delete",
    "删除指定模拟计划（模拟数据，不影响真实选课）；恒定课表不可删除。",
    obj({ plan_id: STR }, ["plan_id"]),
  ),
  tool(
    "plan_set_kind",
    "修改模拟计划类型，仅支持「临时」与「候选」互转；恒定课表不可修改。" +
      "用户满意草稿时可把临时计划转为候选。",
    obj({ plan_id: STR, kind: STR }, ["plan_id", "kind"]),
  ),
  tool(
    "plan_cleanup_temporary",
    "一键清理当前用户的全部临时计划（不可撤销）；不影响候选与恒定课表。",
    obj({}),
  ),
  tool(
    "plan_add_items",
    "向模拟计划批量加课（原子操作，生成版本快照）。" +
      "replace=true 时用该列表替换计划内全部课程。需已登录教务系统解析课程。",
    obj(
      {
        plan_id: STR,
        items: { type: "array", items: ITEM_SCHEMA },
        replace: BOOL,
      },
      ["plan_id", "items"],
    ),
  ),
  tool(
    "plan_remove_items",
    "从模拟计划批量删课（原子操作，生成版本快照）。",
    obj(
      {
        plan_id: STR,
        items: {
          type: "array",
          items: obj({ course_code: STR, seq_code: STR }, ["course_code"]),
        },
      },
      ["plan_id", "items"],
    ),
  ),
  tool(
    "plan_replace_item",
    "用一门新课程替换模拟计划中的指定课程（原子操作，生成版本快照）。" +
      "需已登录教务系统解析课程。",
    obj(
      {
        plan_id: STR,
        old_course_code: STR,
        old_seq_code: STR,
        new_course_code: STR,
        new_seq_code: STR,
        force: BOOL,
      },
      ["plan_id", "old_course_code", "new_course_code"],
    ),
  ),
  tool(
    "plan_patch_item",
    "更新模拟计划中单门课程的锁定/必选/强制标记（生成版本快照）。",
    obj(
      {
        plan_id: STR,
        course_code: STR,
        seq_code: STR,
        locked: BOOL,
        required: BOOL,
        forced: BOOL,
      },
      ["plan_id", "course_code"],
    ),
  ),
  tool(
    "plan_get",
    "读取指定模拟计划的完整课程列表，并设为当前计划。",
    obj({ plan_id: STR }, ["plan_id"]),
  ),
  tool(
    "plan_analyze",
    "对模拟计划做压力/概率分析（只读）。iterations 为蒙特卡洛次数（有上限）。",
    obj({ plan_id: STR, iterations: INT }, ["plan_id"]),
  ),
  tool(
    "plan_metrics",
    "计算模拟计划的派生指标：逐日占用、早/晚课、晚上无课、全天无课、总学分。",
    obj({ plan_id: STR, week: INT }, ["plan_id"]),
  ),
  tool(
    "plan_optimize",
    "按通用约束优化模拟计划：冲突/禁用时段/早晚课上限/学分上下限为硬约束，" +
      "类别/关键词/热度代理按权重打分。apply=true 时通过版本化写入替换计划课程。" +
      "需已登录教务系统获取候选课程。",
    obj(
      {
        plan_id: STR,
        candidate_limit: INT,
        constraints: CONSTRAINTS_SCHEMA,
        apply: BOOL,
      },
      ["plan_id"],
    ),
  ),
  tool(
    "plan_list_versions",
    "列出模拟计划的版本历史（最新在前）。",
    obj({ plan_id: STR }, ["plan_id"]),
  ),
  tool(
    "plan_restore_version",
    "回滚模拟计划到指定版本；回滚本身生成一条新版本。",
    obj({ plan_id: STR, version_id: STR }, ["plan_id", "version_id"]),
  ),
  tool(
    "ask_user",
    "向用户提问并暂停本次回复。用于在多个可行方案之间取舍或缺少必要信息时；" +
      "options 提供若干选项（id/label/description），用户也可自由输入或选择讨论。",
    obj(
      {
        question: STR,
        options: ASK_OPTIONS_SCHEMA,
        allow_multiple: BOOL,
        context: STR,
      },
      ["question"],
    ),
  ),
]);

export const TOOL_NAMES: readonly string[] = Object.freeze(
  TOOL_SPECS.map((spec) => spec.function.name),
);

// 运行时自检：白名单不得包含真实选课/抢课能力。
const FORBIDDEN_TOOL_MARKERS = ["select", "grab"] as const;
if (
  TOOL_NAMES.some((name) =>
    FORBIDDEN_TOOL_MARKERS.some((marker) => name.toLowerCase().includes(marker)),
  )
) {
  throw new Error("AI 工具注册表不得包含真实选课/抢课能力");
}

/** 返回可发送给上游的工具 schema（注册表本身不含内部 handler）。 */
export function toolSchemas(): ToolSpec[] {
  return TOOL_SPECS.map((spec) => ({
    type: "function",
    function: {
      name: spec.function.name,
      description: spec.function.description,
      parameters: spec.function.parameters,
    },
  }));
}

// ── 依赖注入 ─────────────────────────────────────────────────

export interface AgentLogger {
  warn(message: string): void;
  error?(message: string): void;
}

/** 计划存储的最小接口（便于测试替换 getSettings / rename / delete）。 */
export interface AgentPlanStoreLike {
  getSettings(clientId: string): Promise<PlanSettings>;
  renamePlan(
    clientId: string,
    planId: string,
    name: string,
    source?: PlanSource,
    label?: string,
  ): Promise<Plan | null>;
  deletePlan(clientId: string, planId: string): Promise<boolean>;
}

/** 评价库存储的最小接口。 */
export interface RatingsStoreLike {
  getData(): Promise<RatingsData | null>;
}

export type JwClientGetter = () => Promise<unknown | null>;

export type NormalizedChunk =
  | { type: "content"; text: string }
  | {
      type: "tool_call_delta";
      index: number;
      id?: string | null;
      function: { name?: string | null; arguments?: string | null };
    }
  | { type: "finish"; reason: string };

export type StreamChatFn = (
  provider: ActiveProvider,
  payload: ChatPayload,
) => AsyncIterable<NormalizedChunk>;

export interface ChatPayload {
  model: string;
  messages: Array<Record<string, unknown>>;
  tools: ToolSpec[];
  tool_choice: "auto";
  stream: true;
  temperature: number;
}

export interface AgentRuntimeDeps {
  /** 上游配置存储选项（测试注入临时文件）。 */
  providerOptions?: ProviderStoreOptions;
  planStore?: AgentPlanStoreLike;
  planTools?: PlanTools;
  ratingsStore?: RatingsStoreLike;
  resolvePlanItem?: ResolvePlanItemFn;
  /** 可注入的流式上游；测试用脚本化假流，不联网。 */
  streamChat?: StreamChatFn;
  logger?: AgentLogger;
}

interface ResolvedRuntime {
  providerOptions: ProviderStoreOptions | undefined;
  planStore: AgentPlanStoreLike;
  planTools: PlanTools;
  ratingsStore: RatingsStoreLike;
  resolvePlanItem: ResolvePlanItemFn;
  streamChat: StreamChatFn;
  logger: AgentLogger;
}

function resolveRuntime(deps: AgentRuntimeDeps = {}): ResolvedRuntime {
  const planStore = deps.planStore ?? getPlanStore();
  return {
    providerOptions: deps.providerOptions,
    planStore,
    planTools:
      deps.planTools ??
      new PlanTools({ store: planStore as unknown as PlanStore }),
    ratingsStore: deps.ratingsStore ?? getRatingsStore(),
    resolvePlanItem:
      deps.resolvePlanItem ??
      ((client, courseCode, seqCode) =>
        defaultResolvePlanItem(
          client as Parameters<typeof defaultResolvePlanItem>[0],
          courseCode,
          seqCode,
        )),
    streamChat: deps.streamChat ?? defaultStreamChat,
    logger: deps.logger ?? console,
  };
}

// ── 工具执行上下文 ───────────────────────────────────────────

export interface ToolContextOptions {
  client_id: string;
  conversation: Conversation;
  jw_client_getter?: JwClientGetter | null;
  deps?: AgentRuntimeDeps;
}

export class ToolContext {
  readonly client_id: string;
  readonly conversation: Conversation;
  readonly runtime: ResolvedRuntime;
  private readonly jw_client_getter: JwClientGetter | null;

  constructor(options: ToolContextOptions) {
    this.client_id = options.client_id;
    this.conversation = options.conversation;
    this.jw_client_getter = options.jw_client_getter ?? null;
    this.runtime = resolveRuntime(options.deps);
  }

  async jwClient(): Promise<unknown | null> {
    if (this.jw_client_getter === null) {
      return null;
    }
    try {
      return await this.jw_client_getter();
    } catch (error) {
      this.runtime.logger.warn(
        `Failed to obtain JW client for AI tool: ${errorMessage(error)}`,
      );
      return null;
    }
  }
}

// ── 工具实现 ─────────────────────────────────────────────────

function loginHint(): Record<string, unknown> {
  return {
    error: "需要登录教务系统才能完成该操作；模拟计划的其他工具仍可使用。",
  };
}

/** Python `round(x, 2)` 的银行家舍入等价实现。 */
function round2(value: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const factor = 100;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded: number;
  if (diff < 0.5) {
    rounded = floor;
  } else if (diff > 0.5) {
    rounded = floor + 1;
  } else {
    rounded = floor % 2 === 0 ? floor : floor + 1;
  }
  return rounded / factor + 0;
}

function planBrief(plan: Plan): Record<string, unknown> {
  const total = plan.items.reduce((sum, item) => sum + item.credit, 0);
  return {
    plan_id: plan.id,
    name: plan.name,
    kind: plan.kind,
    item_count: plan.items.length,
    total_credit: round2(total),
    updated_at: plan.updated_at,
  };
}

function itemBrief(item: PlanItem): Record<string, unknown> {
  return {
    course_code: item.course_code,
    seq_code: item.seq_code,
    name: item.name,
    teachers: [...item.teachers],
    credit: item.credit,
    time_slots: item.time_slots.map((slot) => ({ ...slot })),
    campus: item.campus,
    classroom: item.classroom,
    course_category: item.course_category,
    week_desc: item.week_desc,
    remaining: item.remaining,
    selectable: item.selectable,
    select_reasons: [...item.select_reasons],
    locked: item.locked,
    required: item.required,
    forced: item.forced,
    constant: item.constant,
  };
}

function planDetail(plan: Plan): Record<string, unknown> {
  return {
    ...planBrief(plan),
    items: plan.items.map((item) => itemBrief(item)),
  };
}

function activate(ctx: ToolContext, plan: Plan | null): void {
  if (plan !== null) {
    ctx.conversation.active_plan_id = plan.id;
  }
}

async function toolSearchCourses(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const filtered: Record<string, unknown> = {};
  const allowed = new Set(Object.keys(courseQuerySchema.shape));
  for (const [key, value] of Object.entries(args)) {
    if (allowed.has(key)) {
      filtered[key] = value;
    }
  }
  const query: CourseQuery = courseQuerySchema.parse(filtered);
  const courses = await ctx.runtime.planTools.searchCourses(client, query);
  const freshness = await ctx.runtime.planTools.enrollmentFreshness(query.mode);
  const result: Record<string, unknown> = {
    count: courses.length,
    courses: courses.slice(0, MAX_SEARCH_RESULTS),
    truncated: courses.length > MAX_SEARCH_RESULTS,
    enrollments_updated_at: freshness.enrollments_updated_at,
    stale: freshness.stale,
  };
  if (freshness.stale) {
    result.stale_hint =
      "课程人数记录超过 12 小时或未知，请先调用 refresh_enrollments 刷新，" +
      "不要用过期数据下结论。";
  }
  return result;
}

/** 解析课程模式；非法值返回 null，由工具返回可读错误。 */
function parseCourseMode(value: unknown): string | null {
  const mode = String(value ?? "free").trim() || "free";
  return ["free", "plan", "depart", "school"].includes(mode) ? mode : null;
}

async function toolRefreshEnrollments(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const mode = parseCourseMode(args.mode);
  if (mode === null) {
    return { error: "mode 必须是 free、plan、depart 或 school" };
  }
  const rawCodes = Array.isArray(args.course_codes) ? args.course_codes : [];
  const codes = [
    ...new Set(
      rawCodes
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  if (codes.length > 500) {
    return { error: "course_codes 最多 500 门" };
  }
  return ctx.runtime.planTools.refreshEnrollments(
    client,
    mode,
    codes.length > 0 ? codes : null,
  );
}

async function toolSyncCourses(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const mode = parseCourseMode(args.mode);
  if (mode === null) {
    return { error: "mode 必须是 free、plan、depart 或 school" };
  }
  const refresh =
    args.refresh_enrollments === undefined
      ? true
      : Boolean(args.refresh_enrollments);
  return ctx.runtime.planTools.syncCourses(client, mode, refresh);
}

async function toolGetCourseDetail(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const item = await ctx.runtime.resolvePlanItem(
    client,
    String(args.course_code ?? ""),
    String(args.seq_code ?? ""),
  );
  if (item === null) {
    return { error: "未在可选课程目录或当前课表中找到该课程" };
  }
  return itemBrief(item);
}

// ── 教师评价库（只读）────────────────────────────────────────

function ratingsUnavailable(): Record<string, unknown> {
  return { error: "评价数据未导入或未启用" };
}

function clampInt(
  value: unknown,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return defaultValue;
  }
  return Math.max(minimum, Math.min(value, maximum));
}

function ratingStats(profile: JsonObject): JsonObject {
  return asObject(profile.stats) ?? {};
}

function ratingEvaluationCount(profile: JsonObject): number {
  const stats = ratingStats(profile);
  const count = asInteger(stats.evaluation_count);
  if (count !== null) {
    return count;
  }
  return listLength(profile.evaluation_ids);
}

function ratingTeacherBrief(profile: JsonObject): Record<string, unknown> {
  const stats = ratingStats(profile);
  let courseCount = asInteger(stats.course_count);
  if (courseCount === null) {
    courseCount = listLength(profile.course_ids);
  }
  return {
    key: stringOrEmpty(profile.key),
    name: stringOrEmpty(profile.name),
    college: stringOrEmpty(profile.college),
    avg_rate: asNumber(stats.avg_rate),
    evaluation_count: ratingEvaluationCount(profile),
    course_count: courseCount,
    check_dist: asObject(stats.check_dist) ?? {},
    score_dist: asObject(stats.score_dist) ?? {},
    exam_dist: asObject(stats.exam_dist) ?? {},
  };
}

function ratingCourseBrief(profile: JsonObject): Record<string, unknown> {
  const stats = ratingStats(profile);
  let courseCount = asInteger(stats.course_count);
  if (courseCount === null) {
    courseCount = listLength(profile.course_ids);
  }
  return {
    key: stringOrEmpty(profile.key),
    display_name: stringOrEmpty(profile.display_name),
    avg_rate: asNumber(stats.avg_rate),
    evaluation_count: ratingEvaluationCount(profile),
    course_count: courseCount,
    teacher_count: listLength(profile.teachers),
    rate_dist: asObject(stats.rate_dist) ?? {},
    score_dist: asObject(stats.score_dist) ?? {},
    exam_dist: asObject(stats.exam_dist) ?? {},
  };
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

function ratingEvaluationBrief(
  evaluation: JsonObject,
  data: RatingsData,
): Record<string, unknown> {
  const teacherNames: string[] = [];
  const teacherKeys = evaluation.teacher_keys;
  if (Array.isArray(teacherKeys)) {
    for (const teacherKey of teacherKeys) {
      if (typeof teacherKey !== "string") {
        continue;
      }
      const teacher = data.teachers_by_key.get(teacherKey);
      if (teacher !== undefined) {
        const name = stringOrEmpty(teacher.name);
        if (name && !teacherNames.includes(name)) {
          teacherNames.push(name);
        }
      }
    }
  }
  let description = stringOrEmpty(evaluation.description).trim();
  if (description.length > MAX_REVIEW_CHARS) {
    description = `${description.slice(0, MAX_REVIEW_CHARS - 1)}…`;
  }
  return {
    course_name: stringOrEmpty(evaluation.course_name),
    teachers: teacherNames,
    rate: evaluation.rate ?? null,
    check_probability: evaluation.check_probability ?? null,
    score: evaluation.score ?? null,
    exam_method: evaluation.exam_method ?? null,
    created_at: evaluation.created_at ?? null,
    description,
  };
}

function ratingProfileEvaluations(
  data: RatingsData,
  profile: JsonObject,
  index: Map<string, JsonObject[]> | null,
): JsonObject[] {
  const ids = profile.evaluation_ids;
  if (Array.isArray(ids) && ids.length > 0) {
    const resolved: JsonObject[] = [];
    for (const evaluationId of ids) {
      if (typeof evaluationId !== "string") {
        continue;
      }
      const evaluation = data.evals_by_id.get(evaluationId);
      if (evaluation !== undefined) {
        resolved.push(evaluation);
      }
    }
    if (resolved.length > 0) {
      return resolved;
    }
  }
  const key = profile.key;
  if (index !== null && typeof key === "string") {
    return [...(index.get(key) ?? [])];
  }
  return [];
}

function ratingRecentEvaluations(
  evaluations: readonly JsonObject[],
  limit: number,
): JsonObject[] {
  const ordered = [...evaluations].sort((left, right) => {
    const leftKey = [
      stringOrEmpty(left.created_at),
      stringOrEmpty(left.id),
    ].join("\u0000");
    const rightKey = [
      stringOrEmpty(right.created_at),
      stringOrEmpty(right.id),
    ].join("\u0000");
    if (leftKey === rightKey) {
      return 0;
    }
    return leftKey < rightKey ? 1 : -1;
  });
  return ordered.slice(0, limit);
}

function byEvaluationCountThenKey(
  left: JsonObject,
  right: JsonObject,
): number {
  const countDiff =
    ratingEvaluationCount(right) - ratingEvaluationCount(left);
  if (countDiff !== 0) {
    return countDiff;
  }
  // 使用码点顺序比较，与 Python `str` 排序一致（避免 locale 影响）。
  const nameDiff = compareStrings(
    stringOrEmpty(left.name),
    stringOrEmpty(right.name),
  );
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return compareStrings(stringOrEmpty(left.key), stringOrEmpty(right.key));
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function findTeacherProfile(
  data: RatingsData,
  name: string,
  college = "",
): JsonObject | null {
  const raw = String(name ?? "").trim();
  if (!raw) {
    return null;
  }
  const normalized = normalizeName(raw) || raw;
  const candidates = [normalized];
  if (normalized !== raw) {
    candidates.push(raw);
  }
  const collegeName = String(college ?? "").trim();

  for (const candidate of candidates) {
    if (collegeName) {
      const profile = data.teachers_by_key.get(
        `${candidate}|${collegeName}`,
      );
      if (profile !== undefined) {
        return profile;
      }
    }
    const profiles = data.teachers_by_name.get(candidate) ?? [];
    if (profiles.length === 0) {
      continue;
    }
    if (collegeName) {
      const sameCollege = profiles.filter(
        (profile) => stringOrEmpty(profile.college) === collegeName,
      );
      if (sameCollege.length > 0) {
        return sameCollege.reduce((best, item) =>
          compareCountKey(item, best) > 0 ? item : best,
        );
      }
    }
    if (profiles.length === 1) {
      return profiles[0]!;
    }
    return profiles.reduce((best, item) =>
      compareCountKey(item, best) > 0 ? item : best,
    );
  }
  return null;
}

/**
 * Python `max(key=lambda item: (count, str(key)))` 的比较：
 * 返回 >0 表示 left 更大。
 */
function compareCountKey(left: JsonObject, right: JsonObject): number {
  const countDiff =
    ratingEvaluationCount(left) - ratingEvaluationCount(right);
  if (countDiff !== 0) {
    return countDiff;
  }
  const leftKey = stringOrEmpty(left.key);
  const rightKey = stringOrEmpty(right.key);
  if (leftKey === rightKey) {
    return 0;
  }
  return leftKey < rightKey ? -1 : 1;
}

function findCourseProfile(
  data: RatingsData,
  courseName: string,
  teacherName = "",
): JsonObject | null {
  const teacherProfile = teacherName
    ? findTeacherProfile(data, teacherName)
    : null;
  const [profile] = matchCourse(data, courseName, teacherProfile);
  if (profile !== null) {
    return profile;
  }

  const needle = String(courseName ?? "").trim().toLowerCase();
  if (!needle) {
    return null;
  }
  const needleNorm = normCourseName(String(courseName ?? ""));
  let best: JsonObject | null = null;
  let bestCount = -1;
  for (const candidate of data.courses) {
    const key = stringOrEmpty(candidate.key);
    const displayName = stringOrEmpty(candidate.display_name).toLowerCase();
    const baseName = stringOrEmpty(candidate.base_name).toLowerCase();
    if (
      !(
        (needleNorm && key.includes(needleNorm)) ||
        (displayName && displayName.includes(needle)) ||
        (baseName && baseName.includes(needle))
      )
    ) {
      continue;
    }
    const count = ratingEvaluationCount(candidate);
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

async function currentRatingsData(
  ctx: ToolContext,
): Promise<RatingsData | null> {
  return ctx.runtime.ratingsStore.getData();
}

async function toolSearchTeacherRatings(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const data = await currentRatingsData(ctx);
  if (data === null) {
    return ratingsUnavailable();
  }
  const keyword = String(args.keyword ?? "").trim().toLowerCase();
  if (!keyword) {
    return { error: "keyword 不能为空" };
  }
  const limit = clampInt(args.limit, 10, 1, MAX_RATING_RESULTS);
  const matched: JsonObject[] = [];
  for (const profile of data.teachers) {
    const fields: unknown[] = [
      profile.name,
      profile.college,
      profile.same_name_group,
    ];
    if (Array.isArray(profile.aliases)) {
      fields.push(...profile.aliases);
    }
    if (
      fields.some(
        (field) =>
          typeof field === "string" &&
          field &&
          field.toLowerCase().includes(keyword),
      )
    ) {
      matched.push(profile);
    }
  }
  matched.sort(byEvaluationCountThenKey);
  const page = matched.slice(0, limit);
  return {
    count: matched.length,
    teachers: page.map((profile) => ratingTeacherBrief(profile)),
    truncated: matched.length > limit,
  };
}

async function toolGetTeacherRating(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const data = await currentRatingsData(ctx);
  if (data === null) {
    return ratingsUnavailable();
  }
  const name = String(args.name ?? "").trim();
  if (!name) {
    return { error: "name 不能为空" };
  }
  const profile = findTeacherProfile(
    data,
    name,
    String(args.college ?? ""),
  );
  if (profile === null) {
    return { error: "未找到该教师的评价档案" };
  }
  const evaluations = ratingProfileEvaluations(
    data,
    profile,
    data.evals_by_teacher_key,
  );
  const payload = ratingTeacherBrief(profile);
  const courses = profile.courses;
  payload.courses = (Array.isArray(courses) ? courses : [])
    .filter(isPlainJsonObject)
    .slice(0, MAX_RATING_RESULTS)
    .map((course) => ({
      name: stringOrEmpty(course.name),
      campus: stringOrEmpty(course.campus),
      rate: course.rate ?? null,
    }));
  payload.evaluation_total = evaluations.length;
  payload.recent_reviews = ratingRecentEvaluations(
    evaluations,
    MAX_RATING_DETAIL_EVALS,
  ).map((evaluation) => ratingEvaluationBrief(evaluation, data));
  return payload;
}

async function toolGetCourseRatings(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const data = await currentRatingsData(ctx);
  if (data === null) {
    return ratingsUnavailable();
  }
  const courseName = String(args.course_name ?? "").trim();
  if (!courseName) {
    return { error: "course_name 不能为空" };
  }
  const teacherName = String(args.teacher ?? "").trim();
  const profile = findCourseProfile(data, courseName, teacherName);
  if (profile === null) {
    return { error: "未找到该课程的评价档案" };
  }

  let evaluations = ratingProfileEvaluations(
    data,
    profile,
    data.evals_by_course_key,
  );
  if (teacherName) {
    const teacherProfile = findTeacherProfile(data, teacherName);
    if (teacherProfile !== null) {
      const teacherKey = stringOrEmpty(teacherProfile.key);
      if (teacherKey) {
        evaluations = evaluations.filter((evaluation) =>
          arrayOfStrings(evaluation.teacher_keys).includes(teacherKey),
        );
      }
    }
  }

  const teachers = profile.teachers;
  const payload = ratingCourseBrief(profile);
  payload.teachers = (Array.isArray(teachers) ? teachers : [])
    .filter(isPlainJsonObject)
    .slice(0, MAX_RATING_RESULTS)
    .map((teacher) => ({
      key: stringOrEmpty(teacher.key),
      name: stringOrEmpty(teacher.name),
      college: stringOrEmpty(teacher.college),
    }));
  payload.evaluation_total = evaluations.length;
  payload.recent_reviews = ratingRecentEvaluations(
    evaluations,
    MAX_RATING_DETAIL_EVALS,
  ).map((evaluation) => ratingEvaluationBrief(evaluation, data));
  return payload;
}

async function toolSearchReviews(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const data = await currentRatingsData(ctx);
  if (data === null) {
    return ratingsUnavailable();
  }
  const keyword = String(args.keyword ?? "").trim();
  if (!keyword) {
    return { error: "keyword 不能为空" };
  }
  const teacherName = String(args.teacher ?? "").trim();
  const courseName = String(args.course ?? "").trim();
  const limit = clampInt(args.limit, 20, 1, MAX_RATING_RESULTS);

  const needle = keyword.toLowerCase();
  const teacherProfile = teacherName
    ? findTeacherProfile(data, teacherName)
    : null;
  const teacherKey =
    teacherProfile !== null ? stringOrEmpty(teacherProfile.key) : "";
  const courseProfile = courseName
    ? findCourseProfile(data, courseName, teacherName)
    : null;
  const courseKey =
    courseProfile !== null ? stringOrEmpty(courseProfile.key) : "";

  const matched: JsonObject[] = [];
  for (const evaluation of data.evals_by_id.values()) {
    const description = stringOrEmpty(evaluation.description);
    if (!description.toLowerCase().includes(needle)) {
      continue;
    }
    const teacherKeys = arrayOfStrings(evaluation.teacher_keys);
    if (teacherKey) {
      if (!teacherKeys.includes(teacherKey)) {
        continue;
      }
    } else if (teacherName) {
      if (!teacherKeys.some((key) => key.includes(teacherName))) {
        continue;
      }
    }
    if (courseKey) {
      const evaluationCourse = String(
        evaluation.course_name_norm || evaluation.course_name || "",
      );
      if (
        !evaluationCourse.includes(courseKey) &&
        !courseKey.includes(evaluationCourse)
      ) {
        continue;
      }
    } else if (courseName) {
      const evaluationCourse = String(
        evaluation.course_name_norm || evaluation.course_name || "",
      ).toLowerCase();
      if (!evaluationCourse.includes(courseName.toLowerCase())) {
        continue;
      }
    }
    matched.push(evaluation);
  }

  const recent = ratingRecentEvaluations(matched, limit);
  return {
    count: matched.length,
    reviews: recent.map((evaluation) =>
      ratingEvaluationBrief(evaluation, data),
    ),
    truncated: matched.length > limit,
  };
}

function isPlainJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayOfStrings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string");
}

async function toolPlanList(
  ctx: ToolContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const plans = await ctx.runtime.planTools.listPlans(ctx.client_id);
  return {
    plans,
    active_plan_id: ctx.conversation.active_plan_id,
  };
}

async function toolPlanCreate(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const name = String(args.name ?? "").trim();
  if (!name) {
    return { error: "计划名称不能为空" };
  }
  const plan = await ctx.runtime.planTools.createPlan(ctx.client_id, name, [], {
    source: "ai",
    label: "AI 新建计划",
    kind: "temporary",
  });
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanDuplicate(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const plan = await ctx.runtime.planTools.duplicatePlan(
    ctx.client_id,
    String(args.plan_id ?? ""),
    { source: "ai", label: "AI 复制计划" },
  );
  if (plan === null) {
    return { error: "计划不存在" };
  }
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanRename(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const name = String(args.name ?? "").trim();
  if (!name) {
    return { error: "计划名称不能为空" };
  }
  const planId = String(args.plan_id ?? "");
  const existing = await ctx.runtime.planTools.getPlan(ctx.client_id, planId);
  if (existing === null) {
    return { error: "计划不存在" };
  }
  if (existing.kind === "constant") {
    return { error: "恒定课表仅用户可编辑，Agent 不能重命名" };
  }
  const plan = await ctx.runtime.planStore.renamePlan(
    ctx.client_id,
    planId,
    name,
    "ai",
    "AI 重命名计划",
  );
  activate(ctx, plan);
  return plan === null ? { error: "计划不存在" } : planBrief(plan);
}

async function toolPlanDelete(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const planId = String(args.plan_id ?? "");
  const existing = await ctx.runtime.planTools.getPlan(ctx.client_id, planId);
  if (existing === null) {
    return { deleted: false, plan_id: planId };
  }
  if (existing.kind === "constant") {
    return { error: "恒定课表仅用户可编辑，Agent 不能删除" };
  }
  const deleted = await ctx.runtime.planStore.deletePlan(ctx.client_id, planId);
  if (deleted && ctx.conversation.active_plan_id === planId) {
    ctx.conversation.active_plan_id = null;
  }
  return { deleted, plan_id: planId };
}

async function toolPlanSetKind(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const kind = String(args.kind ?? "");
  if (kind !== "temporary" && kind !== "candidate") {
    return { error: "只能改为「临时」或「候选」；恒定课表不可修改类型" };
  }
  const plan = await ctx.runtime.planTools.setPlanKind(
    ctx.client_id,
    String(args.plan_id ?? ""),
    kind,
    { source: "ai", label: "AI 修改课表类型" },
  );
  if (plan === null) {
    return { error: "计划不存在" };
  }
  activate(ctx, plan);
  return planBrief(plan);
}

async function toolPlanCleanupTemporary(
  ctx: ToolContext,
  _args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await ctx.runtime.planTools.cleanupTemporaryPlans(
    ctx.client_id,
  );
  if (
    ctx.conversation.active_plan_id !== null &&
    result.plan_ids.includes(ctx.conversation.active_plan_id)
  ) {
    ctx.conversation.active_plan_id = null;
  }
  return { deleted: result.deleted, plan_ids: result.plan_ids };
}

async function toolPlanAddItems(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const rawItems = Array.isArray(args.items) ? args.items : [];
  const requests: PlanItemAddRequest[] = [];
  for (const raw of rawItems) {
    if (!isPlainJsonObject(raw) || !raw.course_code) {
      continue;
    }
    requests.push(
      planItemAddRequestSchema.parse({
        course_code: String(raw.course_code ?? ""),
        seq_code: String(raw.seq_code ?? ""),
        force: Boolean(raw.force ?? false),
      }),
    );
  }
  if (requests.length === 0) {
    return { error: "items 不能为空" };
  }
  const plan = await ctx.runtime.planTools.addItems(
    ctx.client_id,
    String(args.plan_id ?? ""),
    requests,
    {
      replace: Boolean(args.replace ?? false),
      client,
      source: "ai",
      label: "AI 批量加课",
    },
  );
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanRemoveItems(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawItems = Array.isArray(args.items) ? args.items : [];
  const identifiers: Array<[string, string]> = [];
  for (const raw of rawItems) {
    if (!isPlainJsonObject(raw) || !raw.course_code) {
      continue;
    }
    identifiers.push([
      String(raw.course_code ?? ""),
      String(raw.seq_code ?? ""),
    ]);
  }
  if (identifiers.length === 0) {
    return { error: "items 不能为空" };
  }
  const plan = await ctx.runtime.planTools.removeItems(
    ctx.client_id,
    String(args.plan_id ?? ""),
    identifiers,
    { source: "ai", label: "AI 批量删课" },
  );
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanReplaceItem(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const request = planItemReplaceRequestSchema.parse({
    old_course_code: String(args.old_course_code ?? ""),
    old_seq_code: String(args.old_seq_code ?? ""),
    new_course_code: String(args.new_course_code ?? ""),
    new_seq_code: String(args.new_seq_code ?? ""),
    force: Boolean(args.force ?? false),
  });
  const plan = await ctx.runtime.planTools.replaceItem(
    ctx.client_id,
    String(args.plan_id ?? ""),
    request.old_course_code,
    request.old_seq_code,
    request,
    { client, source: "ai", label: "AI 替换课程" },
  );
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanPatchItem(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const plan = await ctx.runtime.planTools.patchItem(
    ctx.client_id,
    String(args.plan_id ?? ""),
    String(args.course_code ?? ""),
    String(args.seq_code ?? ""),
    {
      locked: nullableBoolean(args.locked),
      required: nullableBoolean(args.required),
      forced: nullableBoolean(args.forced),
    },
    { source: "ai", label: "AI 更新课程标记" },
  );
  activate(ctx, plan);
  return planDetail(plan);
}

function nullableBoolean(value: unknown): boolean | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return Boolean(value);
}

async function toolPlanGet(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const plan = await ctx.runtime.planTools.getPlan(
    ctx.client_id,
    String(args.plan_id ?? ""),
  );
  if (plan === null) {
    return { error: "计划不存在" };
  }
  activate(ctx, plan);
  return planDetail(plan);
}

async function toolPlanAnalyze(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rawIterations = args.iterations;
  const iterations =
    typeof rawIterations === "number" &&
    Number.isInteger(rawIterations) &&
    rawIterations > 0
      ? rawIterations
      : settings.planAnalysisIterations;
  const bounded = Math.max(1, Math.min(iterations, 10000));
  const planId = String(args.plan_id ?? "");
  const analysis: PlanAnalysis = await ctx.runtime.planTools.analyzePlan(
    ctx.client_id,
    planId,
    bounded,
  );
  activate(ctx, await ctx.runtime.planTools.getPlan(ctx.client_id, planId));
  return analysis as unknown as Record<string, unknown>;
}

async function toolPlanMetrics(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const planId = String(args.plan_id ?? "");
  const week =
    typeof args.week === "number" && Number.isInteger(args.week)
      ? args.week
      : null;
  const metrics: PlanMetrics = await ctx.runtime.planTools.planMetrics(
    ctx.client_id,
    planId,
    week,
  );
  activate(ctx, await ctx.runtime.planTools.getPlan(ctx.client_id, planId));
  return metrics as unknown as Record<string, unknown>;
}

async function toolPlanOptimize(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const client = await ctx.jwClient();
  if (client === null) {
    return loginHint();
  }
  const rawConstraints = isPlainJsonObject(args.constraints)
    ? args.constraints
    : {};
  const allowed = new Set(Object.keys(optimizeConstraintsSchema.shape));
  const constraintsInput: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawConstraints)) {
    if (allowed.has(key)) {
      constraintsInput[key] = value;
    }
  }
  const constraints: OptimizeConstraints =
    optimizeConstraintsSchema.parse(constraintsInput);
  const rawLimit = args.candidate_limit;
  const numericLimit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit)
      ? Math.trunc(rawLimit) || 60
      : 60;
  const request: OptimizeRequest = optimizeRequestSchema.parse({
    candidate_limit: numericLimit,
    constraints,
    apply: Boolean(args.apply ?? false),
  });
  const planId = String(args.plan_id ?? "");
  const result = await ctx.runtime.planTools.optimizePlan(
    ctx.client_id,
    planId,
    request,
    { client, source: "ai", label: "AI 优化写回计划" },
  );
  if (result.applied) {
    activate(ctx, await ctx.runtime.planTools.getPlan(ctx.client_id, planId));
  }
  return result as unknown as Record<string, unknown>;
}

async function toolPlanListVersions(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const versions = await ctx.runtime.planTools.listVersions(
    ctx.client_id,
    String(args.plan_id ?? ""),
  );
  return { versions };
}

async function toolPlanRestoreVersion(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const plan = await ctx.runtime.planTools.restoreVersion(
    ctx.client_id,
    String(args.plan_id ?? ""),
    String(args.version_id ?? ""),
    { source: "ai", label: "AI 回滚版本" },
  );
  activate(ctx, plan);
  return planDetail(plan);
}

type ToolHandler = (
  ctx: ToolContext,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

const HANDLERS = new Map<string, ToolHandler>([
  ["search_courses", toolSearchCourses],
  ["refresh_enrollments", toolRefreshEnrollments],
  ["sync_courses", toolSyncCourses],
  ["get_course_detail", toolGetCourseDetail],
  ["search_teacher_ratings", toolSearchTeacherRatings],
  ["get_teacher_rating", toolGetTeacherRating],
  ["get_course_ratings", toolGetCourseRatings],
  ["search_reviews", toolSearchReviews],
  ["plan_list", toolPlanList],
  ["plan_create", toolPlanCreate],
  ["plan_duplicate", toolPlanDuplicate],
  ["plan_rename", toolPlanRename],
  ["plan_delete", toolPlanDelete],
  ["plan_set_kind", toolPlanSetKind],
  ["plan_cleanup_temporary", toolPlanCleanupTemporary],
  ["plan_add_items", toolPlanAddItems],
  ["plan_remove_items", toolPlanRemoveItems],
  ["plan_replace_item", toolPlanReplaceItem],
  ["plan_patch_item", toolPlanPatchItem],
  ["plan_get", toolPlanGet],
  ["plan_analyze", toolPlanAnalyze],
  ["plan_metrics", toolPlanMetrics],
  ["plan_optimize", toolPlanOptimize],
  ["plan_list_versions", toolPlanListVersions],
  ["plan_restore_version", toolPlanRestoreVersion],
]);

// 注册表与实现必须一一对应（ask_user 由循环特殊处理，无 handler）。
{
  const registry = new Set([...HANDLERS.keys(), "ask_user"]);
  const expected = new Set(TOOL_NAMES);
  if (
    registry.size !== expected.size ||
    [...registry].some((name) => !expected.has(name))
  ) {
    throw new Error("AI 工具注册表与实现不一致");
  }
}

/** 执行单个工具，把可读业务异常转为 `{ error }` 返回；不抛出到循环外。 */
export async function executeTool(
  ctx: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const handler = HANDLERS.get(name);
  if (handler === undefined) {
    return { error: `未知工具：${name}` };
  }
  try {
    return await handler(ctx, args);
  } catch (error) {
    if (error instanceof PlanNotFoundError) {
      return { error: "计划不存在" };
    }
    if (error instanceof ItemNotFoundError) {
      return { error: error.message || "课程项不存在" };
    }
    if (error instanceof DuplicateItemError) {
      return { error: `课程已存在：${error.message}` };
    }
    if (error instanceof VersionNotFoundError) {
      return { error: "版本不存在" };
    }
    if (error instanceof IneligibleItemError) {
      return { error: error.message, reasons: [...error.reasons] };
    }
    if (error instanceof ConstantReadOnlyError) {
      return { error: error.message };
    }
    if (error instanceof LoginRequiredError) {
      return { error: error.message };
    }
    if (error instanceof CourseResolutionError) {
      return { error: `无法解析课程：${error.identifier}` };
    }
    if (error instanceof AgentError) {
      return { error: error.message };
    }
    ctx.runtime.logger.warn(
      `AI tool ${name} failed: ${errorMessage(error)}`,
    );
    return { error: `工具执行失败：${name}` };
  }
}

// ── 事件与消息辅助 ───────────────────────────────────────────

export interface AgentEvent {
  event: string;
  data: Record<string, unknown>;
}

function agentEvent(
  name: string,
  data?: Record<string, unknown>,
): AgentEvent {
  return { event: name, data: data ?? {} };
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (isPlainJsonObject(raw)) {
    return raw;
  }
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  if (typeof raw !== "string") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function serializeForEvent(value: unknown): unknown {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return { error: "工具结果无法序列化" };
  }
  if (text.length <= MAX_EVENT_RESULT_CHARS) {
    return value;
  }
  return { truncated: true, content: text.slice(0, MAX_EVENT_RESULT_CHARS) };
}

function serializeToolResult(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = JSON.stringify({ error: "工具结果无法序列化" });
  }
  if (text.length > MAX_TOOL_RESULT_CHARS) {
    return JSON.stringify({
      truncated: true,
      content: text.slice(0, MAX_TOOL_RESULT_CHARS),
    });
  }
  return text;
}

function finishTurn(conversation: Conversation): void {
  conversation.updated_at = Date.now() / 1000;
}

async function resolveSystemPrompt(
  clientId: string,
  runtime: ResolvedRuntime,
): Promise<string> {
  try {
    const planSettings = await runtime.planStore.getSettings(clientId);
    return buildSystemPrompt(planSettings, settings.aiSystemPrompt);
  } catch (error) {
    runtime.logger.warn(
      `Failed to load plan settings for AI prompt: ${errorMessage(error)}`,
    );
    return settings.aiSystemPrompt;
  }
}

/**
 * 请求前规范化会话消息中的工具轮次，避免因格式细节触发上游 400：
 *
 * - assistant 的 `tool_calls[].function.arguments` 为空时补 `"{}"`；
 * - 缺失 `tool_call_id` 的 tool 消息不发送（无法与 assistant 配对）；
 * - assistant 有 `tool_calls` 时不发送空 `content`，其余 content 统一为字符串。
 */
export function normalizeToolTurnMessages(
  messages: readonly ChatMessage[],
): Array<Record<string, unknown>> {
  const normalized: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      const entry: Record<string, unknown> = { role: "assistant" };
      const calls =
        Array.isArray(message.tool_calls) && message.tool_calls.length > 0
          ? message.tool_calls
          : null;
      if (typeof message.content === "string") {
        entry.content = message.content;
      } else if (calls === null) {
        entry.content = "";
      }
      if (calls !== null) {
        entry.tool_calls = calls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.function.name,
            arguments:
              typeof call.function.arguments === "string" &&
              call.function.arguments.trim() !== ""
                ? call.function.arguments
                : "{}",
          },
        }));
      }
      normalized.push(entry);
      continue;
    }

    if (message.role === "tool") {
      if (!message.tool_call_id) {
        continue;
      }
      const content = message.content;
      normalized.push({
        role: "tool",
        tool_call_id: message.tool_call_id,
        content:
          typeof content === "string" ? content : content == null ? "" : String(content),
      });
      continue;
    }

    const content = message.content;
    normalized.push({
      role: message.role,
      content:
        typeof content === "string" ? content : content == null ? "" : String(content),
    });
  }
  return normalized;
}

function buildPayload(
  provider: ActiveProvider,
  conversation: Conversation,
): ChatPayload {
  const messages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content: conversation.system_prompt || settings.aiSystemPrompt,
    },
  ];
  messages.push(...normalizeToolTurnMessages(conversation.messages));
  return {
    model: provider.model,
    messages,
    tools: toolSchemas(),
    tool_choice: "auto",
    stream: true,
    temperature: 0.2,
  };
}

function accumulateToolCall(
  acc: Map<number, ToolCall>,
  chunk: Extract<NormalizedChunk, { type: "tool_call_delta" }>,
): void {
  const index = Number.isInteger(chunk.index) ? chunk.index : 0;
  let entry = acc.get(index);
  if (entry === undefined) {
    entry = {
      id: "",
      type: "function",
      function: { name: "", arguments: "" },
    };
    acc.set(index, entry);
  }
  if (chunk.id) {
    entry.id = chunk.id;
  }
  if (chunk.function.name) {
    entry.function.name = chunk.function.name;
  }
  if (chunk.function.arguments) {
    entry.function.arguments += chunk.function.arguments;
  }
}

function finalizeToolCalls(acc: Map<number, ToolCall>): ToolCall[] {
  const calls: ToolCall[] = [];
  const indices = [...acc.keys()].sort((left, right) => left - right);
  for (const index of indices) {
    const entry = acc.get(index)!;
    if (!entry.function.name) {
      continue;
    }
    if (!entry.id) {
      entry.id = `call_${index}_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    }
    calls.push(entry);
  }
  return calls;
}

// ── 上游流式调用 ─────────────────────────────────────────────

/** 去除错误体中可能出现的 Authorization / API Key / 密钥等敏感片段。 */
function redactUpstreamText(text: string): string {
  return text
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [已隐藏]")
    .replace(
      /\b(api[_-]?key|authorization|secret|password|token)\b\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,}]+)/gi,
      "$1=[已隐藏]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{4}[A-Za-z0-9_-]+/g, "sk-[已隐藏]");
}

/** 把空白折叠为单个空格并截断到 `maxLength` 字符。 */
function truncateUpstreamText(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(1, maxLength - 1))}…`;
}

function extractErrorMessage(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractErrorMessage(item);
      if (found) {
        return found;
      }
    }
    return "";
  }
  if (isPlainJsonObject(value)) {
    for (const key of ["message", "error", "detail", "msg"]) {
      const found = extractErrorMessage(value[key]);
      if (found) {
        return found;
      }
    }
  }
  return "";
}

/**
 * 从上游错误体提取脱敏、截断的中文摘要（供日志与可读错误使用）。
 * 解析失败时回退到原始文本；绝不包含 Authorization / Key / 密文。
 */
export function summarizeUpstreamBody(body: string, maxLength = 200): string {
  const redacted = redactUpstreamText(body || "");
  let raw = "";
  try {
    raw = extractErrorMessage(JSON.parse(redacted));
  } catch {
    raw = "";
  }
  const text = raw || redacted;
  return truncateUpstreamText(text, maxLength);
}

/** 把上游 HTTP 状态码与错误体映射为可读中文（不含 Key）。 */
export function classifyHttpError(status: number, body: string): string {
  if (status === 401) {
    return "上游认证失败，请检查 API Key";
  }
  if (status === 403) {
    return "上游拒绝访问，请检查账号权限";
  }
  if (status === 404) {
    return "上游接口不存在，请检查 base_url";
  }
  if (status === 429) {
    return "上游限流，请稍后重试";
  }
  if (status === 400 || status === 422) {
    // 仅当上游明确表示不支持 tools 时才提示更换模型；普通参数错误不再误判。
    if (isExplicitToolsUnsupported(status, body)) {
      return "上游不支持原生 tools（本工具不做 JSON 降级），请更换支持 tool calling 的模型";
    }
    const summary = summarizeUpstreamBody(body);
    return summary
      ? `上游请求被拒绝：${summary}`
      : "上游请求被拒绝，请检查模型是否支持原生 tools 与流式调用";
  }
  return `上游返回 HTTP ${status}，请稍后重试`;
}

/** 把上游原始 chunk 规整为增量事件（与 Python `_normalize_stream_chunk` 一致）。 */
export function normalizeStreamChunk(chunk: unknown): NormalizedChunk[] {
  if (!isPlainJsonObject(chunk)) {
    return [];
  }
  const choices = chunk.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return [];
  }
  const choice = choices[0];
  if (!isPlainJsonObject(choice)) {
    return [];
  }
  const events: NormalizedChunk[] = [];
  const delta = choice.delta;
  if (isPlainJsonObject(delta)) {
    const content = delta.content;
    if (typeof content === "string" && content) {
      events.push({ type: "content", text: content });
    }
    const toolCalls = delta.tool_calls;
    if (Array.isArray(toolCalls)) {
      for (const call of toolCalls) {
        if (!isPlainJsonObject(call)) {
          continue;
        }
        const fn = isPlainJsonObject(call.function) ? call.function : {};
        events.push({
          type: "tool_call_delta",
          index: Number.isInteger(call.index) ? (call.index as number) : 0,
          id: typeof call.id === "string" ? call.id : null,
          function: {
            name: typeof fn.name === "string" ? fn.name : null,
            arguments: typeof fn.arguments === "string" ? fn.arguments : null,
          },
        });
      }
    }
  }
  const finishReason = choice.finish_reason;
  if (typeof finishReason === "string" && finishReason) {
    events.push({ type: "finish", reason: finishReason });
  }
  return events;
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 2000);
  } catch {
    return "";
  }
}

/** 默认上游流式实现：`fetch` + SSE 解析；测试通过注入假流替换。 */
export async function* defaultStreamChat(
  provider: ActiveProvider,
  payload: ChatPayload,
): AsyncGenerator<NormalizedChunk, void, void> {
  const url = `${provider.base_url.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${provider.api_key ?? ""}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT * 1000,
  );

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new AgentUpstreamError("上游响应超时，请稍后重试");
      }
      throw new AgentUpstreamError(
        "无法连接到 AI 上游，请检查网络与 base_url",
      );
    }

    if (response.status !== 200) {
      const body = await readErrorBody(response);
      if (response.status >= 400 && response.status < 500) {
        // 仅记录到服务端日志：脱敏并截断，不进入 SSE 或响应。
        console.warn(
          `AI upstream rejected request: status=${response.status} body=${summarizeUpstreamBody(
            body,
            500,
          )}`,
        );
      }
      throw new AgentUpstreamError(
        classifyHttpError(response.status, body),
      );
    }
    if (response.body === null) {
      throw new AgentUpstreamError(
        "上游返回了空响应，请检查上游实现",
      );
    }

    const parser = new SseParser();
    const decoder = new TextDecoder("utf-8");
    let done = false;
    const queue: NormalizedChunk[] = [];

    const pushEvents = (events: ReturnType<SseParser["feed"]>): void => {
      for (const event of events) {
        const data = event.data.trim();
        if (!data) {
          continue;
        }
        if (data === "[DONE]") {
          done = true;
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        queue.push(...normalizeStreamChunk(parsed));
      }
    };

    const reader = response.body.getReader();
    try {
      while (!done) {
        const { value, done: streamDone } = await reader.read();
        if (streamDone) {
          break;
        }
        if (value) {
          pushEvents(parser.feed(decoder.decode(value, { stream: true })));
        }
        while (queue.length > 0) {
          yield queue.shift()!;
        }
      }
      const tail = decoder.decode();
      if (tail) {
        pushEvents(parser.feed(tail));
      }
      pushEvents(parser.flush());
      while (queue.length > 0) {
        yield queue.shift()!;
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw new AgentUpstreamError("上游响应超时，请稍后重试");
      }
      throw new AgentUpstreamError(
        "无法连接到 AI 上游，请检查网络与 base_url",
      );
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    clearTimeout(timer);
  }
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

// ── Agent 循环 ───────────────────────────────────────────────

async function activeProvider(
  clientId: string,
  runtime: ResolvedRuntime,
): Promise<ActiveProvider> {
  let provider: ActiveProvider | null;
  try {
    provider = await getActiveProvider(
      clientId,
      runtime.providerOptions,
    );
  } catch (error) {
    if (error instanceof CryptoError) {
      runtime.logger.error?.(
        `Failed to decrypt AI provider key: ${errorMessage(error)}`,
      );
      throw new AgentError("AI 上游 API Key 解密失败，请重新保存 Key");
    }
    throw error;
  }
  if (provider === null) {
    throw new AgentError(
      "未配置可用的 AI 上游，请先在设置页添加并启用一个支持原生 tools 的模型",
    );
  }
  if (!provider.api_key) {
    throw new AgentError("当前 AI 上游未设置 API Key，请在设置页补充");
  }
  return provider;
}

function makePending(
  call: ToolCall,
  args: Record<string, unknown>,
  followups: readonly ToolCall[],
): PendingQuestion {
  const rawOptions = Array.isArray(args.options) ? args.options : [];
  const cleanedOptions: AskOption[] = [];
  for (const option of rawOptions) {
    if (!isPlainJsonObject(option)) {
      continue;
    }
    cleanedOptions.push({
      id: String(option.id ?? ""),
      label: String(option.label ?? ""),
      description: String(option.description ?? ""),
    });
  }
  return {
    tool_call_id: call.id,
    question: String(args.question ?? "").trim() || "请补充信息",
    options: cleanedOptions,
    allow_multiple: Boolean(args.allow_multiple ?? false),
    context: String(args.context ?? ""),
    followups: [...followups],
  };
}

function askUserEvent(pending: PendingQuestion): Record<string, unknown> {
  return {
    tool_call_id: pending.tool_call_id,
    question: pending.question,
    options: pending.options,
    allow_multiple: pending.allow_multiple,
    context: pending.context,
  };
}

async function* runLoop(
  ctx: ToolContext,
  provider: ActiveProvider,
): AsyncGenerator<AgentEvent, void, void> {
  const conversation = ctx.conversation;
  const runtime = ctx.runtime;

  while (true) {
    const payload = buildPayload(provider, conversation);
    const textParts: string[] = [];
    const toolAcc = new Map<number, ToolCall>();
    let finishReason: string | null = null;

    try {
      for await (const chunk of runtime.streamChat(provider, payload)) {
        if (chunk.type === "content") {
          textParts.push(chunk.text);
          yield agentEvent("delta", { content: chunk.text });
        } else if (chunk.type === "tool_call_delta") {
          accumulateToolCall(toolAcc, chunk);
        } else if (chunk.type === "finish") {
          finishReason = chunk.reason;
        }
      }
    } catch (error) {
      if (error instanceof AgentError) {
        yield agentEvent("error", { message: error.message });
        return;
      }
      throw error;
    }

    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: textParts.join("") || null,
    };
    const calls = finalizeToolCalls(toolAcc);
    if (calls.length > 0) {
      assistantMessage.tool_calls = calls;
    }
    conversation.messages.push(assistantMessage);

    if (calls.length === 0) {
      finishTurn(conversation);
      yield agentEvent("done", {
        finish_reason: finishReason ?? "stop",
      });
      return;
    }

    for (let position = 0; position < calls.length; position += 1) {
      const call = calls[position]!;
      const name = call.function.name;
      const args = parseArguments(call.function.arguments);
      yield agentEvent("tool_call", {
        id: call.id,
        name,
        arguments: args,
      });

      if (name === "ask_user") {
        const pending = makePending(call, args, calls.slice(position + 1));
        conversation.pending = pending;
        conversation.updated_at = Date.now() / 1000;
        yield agentEvent("ask_user", askUserEvent(pending));
        return;
      }

      const result = await executeTool(ctx, name, args);
      conversation.messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: serializeToolResult(result),
      });
      conversation.recent_tool_results = [
        ...conversation.recent_tool_results,
        { name, result: serializeForEvent(result) },
      ].slice(-MAX_RECENT_TOOL_RESULTS);
      yield agentEvent("tool_result", {
        id: call.id,
        name,
        result: serializeForEvent(result),
      });
    }
  }
}

async function* runFollowups(
  ctx: ToolContext,
  followups: readonly ToolCall[],
): AsyncGenerator<AgentEvent, void, void> {
  for (let position = 0; position < followups.length; position += 1) {
    const call = followups[position]!;
    const name = call.function.name;
    const args = parseArguments(call.function.arguments);
    yield agentEvent("tool_call", {
      id: call.id,
      name,
      arguments: args,
    });
    if (name === "ask_user") {
      const nested = makePending(
        call,
        args,
        followups.slice(position + 1),
      );
      ctx.conversation.pending = nested;
      yield agentEvent("ask_user", askUserEvent(nested));
      return;
    }
    const result = await executeTool(ctx, name, args);
    ctx.conversation.messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: serializeToolResult(result),
    });
    yield agentEvent("tool_result", {
      id: call.id,
      name,
      result: serializeForEvent(result),
    });
  }
}

// ── 对外入口 ─────────────────────────────────────────────────

export interface ChatRunOptions {
  jw_client_getter?: JwClientGetter | null;
  deps?: AgentRuntimeDeps;
}

/** 处理一条用户消息并产出流式事件。 */
export async function* startChat(
  clientId: string,
  conversationId: string,
  message: string,
  options: ChatRunOptions = {},
): AsyncGenerator<AgentEvent, void, void> {
  const key = sessionKey(clientId, conversationId);
  let conversation = sessions.get(key);
  if (conversation === undefined) {
    conversation = new Conversation(clientId, conversationId);
    sessions.set(key, conversation);
  }

  if (conversation.pending !== null) {
    yield agentEvent("error", {
      message: "当前会话有待回答的问题，请先回答或选择「聊聊这一点」",
    });
    return;
  }

  const text = (message ?? "").trim();
  if (!text) {
    yield agentEvent("error", { message: "消息不能为空" });
    return;
  }

  conversation.messages.push({ role: "user", content: text });
  conversation.updated_at = Date.now() / 1000;

  const runtime = resolveRuntime(options.deps);
  // 会话开始时按 client_id 读取计划设置并注入基本要求；失败时回退原提示词。
  conversation.system_prompt = await resolveSystemPrompt(clientId, runtime);

  let provider: ActiveProvider;
  try {
    provider = await activeProvider(clientId, runtime);
  } catch (error) {
    if (error instanceof AgentError) {
      yield agentEvent("error", { message: error.message });
      return;
    }
    throw error;
  }

  const ctx = new ToolContext({
    client_id: clientId,
    conversation,
    jw_client_getter: options.jw_client_getter ?? null,
    deps: options.deps,
  });

  yield agentEvent("start", {
    conversation_id: conversationId,
    provider: provider.name,
    model: provider.model,
    active_plan_id: conversation.active_plan_id,
  });
  yield* runLoop(ctx, provider);
}

/** 用 ask_user 的回答恢复循环。`pending` 由 `prepareAnswer` 原子取得。 */
export async function* resumeChat(
  clientId: string,
  conversationId: string,
  pending: PendingQuestion,
  answer: AskUserAnswer,
  options: ChatRunOptions = {},
): AsyncGenerator<AgentEvent, void, void> {
  const conversation = sessions.get(sessionKey(clientId, conversationId));
  if (conversation === undefined) {
    yield agentEvent("error", { message: "会话不存在或已重置" });
    return;
  }

  const runtime = resolveRuntime(options.deps);

  let provider: ActiveProvider;
  try {
    provider = await activeProvider(clientId, runtime);
  } catch (error) {
    if (error instanceof AgentError) {
      yield agentEvent("error", { message: error.message });
      return;
    }
    throw error;
  }

  const ctx = new ToolContext({
    client_id: clientId,
    conversation,
    jw_client_getter: options.jw_client_getter ?? null,
    deps: options.deps,
  });

  yield agentEvent("start", {
    conversation_id: conversationId,
    provider: provider.name,
    model: provider.model,
    resumed: true,
    active_plan_id: conversation.active_plan_id,
  });

  const text = (answer.text ?? "").trim();
  // 回答作为 tool 结果写回，保持 OpenAI assistant(tool_calls) → tool 的消息配对。
  const answerPayload = {
    option_ids: [...answer.option_ids],
    text,
    discuss: Boolean(answer.discuss),
  };
  conversation.messages.push({
    role: "tool",
    tool_call_id: pending.tool_call_id,
    content: serializeToolResult(answerPayload),
  });
  yield agentEvent("tool_result", {
    id: pending.tool_call_id,
    name: "ask_user",
    result: answerPayload,
  });

  // 先补齐同批 assistant 消息的其余 tool 结果，再插入讨论消息，
  // 保证 assistant(tool_calls) → tool 的消息配对不被 user 消息打断。
  yield* runFollowups(ctx, pending.followups);
  if (conversation.pending !== null) {
    return;
  }

  if (answer.discuss) {
    // 关闭问题并转为普通用户消息，继续讨论。
    const discussion = text || "我们聊聊这个问题";
    conversation.messages.push({
      role: "user",
      content: `关于问题「${pending.question}」：${discussion}`,
    });
  }

  yield* runLoop(ctx, provider);
}
