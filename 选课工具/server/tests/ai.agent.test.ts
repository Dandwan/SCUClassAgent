import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AgentConversationConflict,
  AgentUpstreamError,
  clearAllConversations,
  classifyHttpError,
  executeTool,
  getConversation,
  normalizeToolTurnMessages,
  prepareAnswer,
  prepareChat,
  resumeChat,
  startChat,
  toolSchemas,
  TOOL_NAMES,
  TOOL_SPECS,
  Conversation,
  ToolContext,
  type AgentEvent,
  type AgentRuntimeDeps,
  type ChatPayload,
  type NormalizedChunk,
  type StreamChatFn,
} from "../src/ai/agent.js";
import { activateProvider, createProvider } from "../src/ai/providers.js";
import {
  courseInfoSchema,
  planItemSchema,
  planSettingsSchema,
  type CourseInfo,
  type Plan,
} from "../src/models/schemas.js";
import { PlanStore } from "../src/plans/store.js";
import { PlanTools, type RefreshEnrollmentsFn } from "../src/plans/tools.js";
import { CourseCache } from "../src/cache/cacheManager.js";
import type { RatingsData } from "../src/ratings/loader.js";

const HEADERS_CLIENT = "client-ai-agent-0001";
const CID = HEADERS_CLIENT;
const FAKE_KEY = "unit-test-agent-key-xyz789";

// ── 假流 ─────────────────────────────────────────────────────

interface ScriptedStream extends StreamChatFn {
  calls: number;
}

/** 按轮次返回预设 chunk 的假 `streamChat`；同一轮内分片累积。 */
function scriptedStream(rounds: NormalizedChunk[][]): ScriptedStream {
  const fn: ScriptedStream = Object.assign(
    (
      _provider: Parameters<StreamChatFn>[0],
      _payload: Parameters<StreamChatFn>[1],
    ) => {
      const index = Math.min(fn.calls, rounds.length - 1);
      fn.calls += 1;
      const chunks = rounds[index] ?? [];
      return (async function* () {
        for (const chunk of chunks) {
          yield chunk;
        }
      })();
    },
    { calls: 0 },
  );
  return fn;
}

function raisingStream(error: Error): StreamChatFn {
  return () =>
    (async function* (): AsyncGenerator<NormalizedChunk, void, void> {
      throw error;
    })();
}

function textRound(text = "好的"): NormalizedChunk[] {
  return [
    { type: "content", text },
    { type: "finish", reason: "stop" },
  ];
}

/** 构造一轮 tool_call chunk；每个 call 为 [id, name, arguments 分片列表]。 */
function toolRound(
  ...calls: Array<[string, string, string[]]>
): NormalizedChunk[] {
  const chunks: NormalizedChunk[] = [];
  calls.forEach(([callId, name, argumentsFragments], index) => {
    argumentsFragments.forEach((fragment, position) => {
      chunks.push({
        type: "tool_call_delta",
        index,
        id: position === 0 ? callId : null,
        function: {
          name: position === 0 ? name : null,
          arguments: fragment,
        },
      });
    });
  });
  chunks.push({ type: "finish", reason: "tool_calls" });
  return chunks;
}

function askRound(question = "你更想晚上没课还是少早八？"): NormalizedChunk[] {
  const args = JSON.stringify({
    question,
    options: [
      { id: "evening", label: "晚上没课" },
      { id: "morning", label: "少早八" },
    ],
    allow_multiple: false,
  });
  return toolRound(["call_ask_1", "ask_user", [args]]);
}

async function collect(
  events: AsyncIterable<AgentEvent>,
): Promise<AgentEvent[]> {
  const result: AgentEvent[] = [];
  for await (const event of events) {
    result.push(event);
  }
  return result;
}

function names(events: AgentEvent[]): string[] {
  return events.map((event) => event.event);
}

// ── 评价库假数据 ─────────────────────────────────────────────

const RATING_TEACHER = {
  key: "吴永超|马克思主义学院",
  name: "吴永超",
  college: "马克思主义学院",
  same_name_group: "吴永超",
  aliases: ["吴永超"],
  course_ids: ["course-1"],
  courses: [
    {
      id: "course-1",
      name: "习近平新时代中国特色社会主义思想概论",
      campus: "江安",
      category: 33,
      rate: 4.0,
    },
  ],
  stats: {
    course_count: 1,
    evaluation_count: 2,
    avg_rate: 4.5,
    rate_dist: { "4.0": 1, "5.0": 1 },
    check_dist: { "10": 1, "80": 1 },
    score_dist: { "40": 1, "50": 1 },
    exam_dist: { "20": 2 },
  },
  evaluation_ids: ["eval-2", "eval-1"],
};

const RATING_COURSE = {
  key: "习近平新时代中国特色社会主义思想概论",
  display_name: "习近平新时代中国特色社会主义思想概论",
  base_name: "习近平新时代中国特色社会主义思想概论",
  course_ids: ["course-1"],
  course_count: 1,
  teachers: [
    {
      key: "吴永超|马克思主义学院",
      name: "吴永超",
      college: "马克思主义学院",
    },
  ],
  campuses: ["江安"],
  categories: [33],
  stats: {
    course_count: 1,
    evaluation_count: 2,
    avg_rate: 4.5,
    rate_dist: { "4.0": 1, "5.0": 1 },
    check_dist: { "10": 1, "80": 1 },
    score_dist: { "40": 1, "50": 1 },
    exam_dist: { "20": 2 },
  },
  evaluation_ids: ["eval-2", "eval-1"],
};

const RATING_EVALUATIONS = {
  "eval-1": {
    id: "eval-1",
    course_id: "course-1",
    course_name: "习近平新时代中国特色社会主义思想概论",
    course_name_norm: "习近平新时代中国特色社会主义思想概论",
    teacher_keys: ["吴永超|马克思主义学院"],
    rate: 4.0,
    check_probability: 10,
    score: 40,
    exam_method: 20,
    description: "课程内容充实，作业适中。",
    created_at: "2025-01-02T00:00:00+08:00",
  },
  "eval-2": {
    id: "eval-2",
    course_id: "course-1",
    course_name: "习近平新时代中国特色社会主义思想概论",
    course_name_norm: "习近平新时代中国特色社会主义思想概论",
    teacher_keys: ["吴永超|马克思主义学院"],
    rate: 5.0,
    check_probability: 80,
    score: 50,
    exam_method: 20,
    description: "老师人很好，上课回答问题可以加分。",
    created_at: "2026-01-02T00:00:00+08:00",
  },
};

function makeRatingData(): RatingsData {
  const teacher = { ...RATING_TEACHER };
  const course = { ...RATING_COURSE };
  const evaluations = { ...RATING_EVALUATIONS };
  const evaluationsList = Object.values(evaluations);
  return {
    manifest: {},
    schema_version: 1,
    generated_at: "2026-01-01T00:00:00+00:00",
    source: "test",
    counts: { teachers: 1, courses: 1, evaluations: 2 },
    teachers: [teacher],
    courses: [course],
    teachers_by_key: new Map([[teacher.key, teacher]]),
    teachers_by_name: new Map([[teacher.name, [teacher]]]),
    courses_by_key: new Map([[course.key, course]]),
    evals_by_id: new Map(Object.entries(evaluations)),
    evals_by_teacher_key: new Map([[teacher.key, evaluationsList]]),
    evals_by_course_key: new Map([[course.key, evaluationsList]]),
  };
}

// ── 夹具 ─────────────────────────────────────────────────────

interface Harness {
  dir: string;
  planStore: PlanStore;
  planTools: PlanTools;
  courseCache: CourseCache;
  refreshCalls: () => number;
  deps: AgentRuntimeDeps;
  stream: ScriptedStream;
  setStream(stream: StreamChatFn): void;
  setRatings(data: RatingsData | null): void;
  setCourses(courses: CourseInfo[]): void;
}

let harness: Harness;

async function makeHarness(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), "scu-ai-agent-"));
  const planStore = new PlanStore({
    baseDir: join(dir, "plans"),
    logger: { warn() {} },
  });
  const providerOptions = {
    filePath: join(dir, "ai", "ai_providers.json"),
    keyPath: join(dir, "ai", "ai_master.key"),
    logger: { warn() {} },
  };
  const provider = await createProvider(
    CID,
    {
      name: "测试上游",
      base_url: "https://api.example.com/v1",
      model: "model-test",
      api_key: FAKE_KEY,
    },
    providerOptions,
  );
  await activateProvider(CID, provider.id, providerOptions);

  let courses: CourseInfo[] = [];
  const courseCache = new CourseCache({ dir: join(dir, "courses") });
  let refreshCalls = 0;
  const refreshEnrollments: RefreshEnrollmentsFn = async (_client, targets) => {
    refreshCalls += 1;
    for (const target of targets) {
      target.enrolled = 9;
    }
    return { updated: targets.length, failed: 0 };
  };
  const planTools = new PlanTools({
    store: planStore,
    fetchAvailableCourses: async () => courses,
    scheduleItems: async () => [],
    resolvePlanItem: async () => null,
    courseCache,
    refreshEnrollments,
  });

  let ratingsData: RatingsData | null = null;
  const ratingsStore = { getData: async () => ratingsData };

  let stream: StreamChatFn = scriptedStream([textRound("好的")]);
  const deps: AgentRuntimeDeps = {
    providerOptions,
    planStore,
    planTools,
    ratingsStore,
    resolvePlanItem: async () => null,
    streamChat: (providerArg, payloadArg) => stream(providerArg, payloadArg),
    logger: { warn() {}, error() {} },
  };

  const result: Harness = {
    dir,
    planStore,
    planTools,
    courseCache,
    refreshCalls: () => refreshCalls,
    deps,
    stream: scriptedStream([textRound("好的")]),
    setStream(next) {
      stream = next;
    },
    setRatings(data) {
      ratingsData = data;
    },
    setCourses(next) {
      courses = next;
    },
  };
  result.stream = stream as ScriptedStream;
  return result;
}

function context(
  conversationId = "conv-tools",
  options: { loggedIn?: boolean; deps?: AgentRuntimeDeps } = {},
): ToolContext {
  const conversation = new Conversation(CID, conversationId);
  return new ToolContext({
    client_id: CID,
    conversation,
    jw_client_getter:
      options.loggedIn === false ? null : async () => ({}),
    deps: options.deps ?? harness.deps,
  });
}

beforeEach(async () => {
  clearAllConversations();
  harness = await makeHarness();
});

afterEach(async () => {
  await rm(harness.dir, { recursive: true, force: true });
});

// ── Agent 循环 ───────────────────────────────────────────────

describe("Agent 循环", () => {
  it("普通回复流式输出 delta 与 done", async () => {
    const stream = scriptedStream([textRound("你好，我可以帮你规划模拟课表")]);
    harness.setStream(stream);
    const events = await collect(
      startChat(CID, "conv-plain", "你好", { deps: harness.deps }),
    );

    expect(names(events)).toEqual(["start", "delta", "done"]);
    expect(events[1]!.data.content).toBe("你好，我可以帮你规划模拟课表");
    const conversation = getConversation(CID, "conv-plain");
    expect(conversation).not.toBeNull();
    expect(conversation!.messages[0]).toEqual({
      role: "user",
      content: "你好",
    });
    expect(conversation!.messages.at(-1)!.role).toBe("assistant");
  });

  it("基本要求注入系统提示词", async () => {
    await harness.planStore.saveSettings(
      CID,
      planSettingsSchema.parse({
        my_major: "计算机科学与技术",
        campus: "江安校区",
        expected_credits: 20,
        required_courses: ["英语"],
        preferred_tags: ["给分高"],
        avoid_tags: ["早八"],
        extra_notes: "希望不要太满。",
      }),
    );
    let captured: ChatPayload | null = null;
    harness.setStream((_provider, payload) => {
      captured = payload;
      return (async function* () {
        yield { type: "content", text: "好的" } as NormalizedChunk;
        yield { type: "finish", reason: "stop" } as NormalizedChunk;
      })();
    });

    await collect(
      startChat(CID, "conv-requirements", "你好", { deps: harness.deps }),
    );

    const system = captured!.messages[0]! as { role: string; content: string };
    expect(system.role).toBe("system");
    for (const expected of [
      "计算机科学与技术",
      "江安校区",
      "英语",
      "给分高",
      "早八",
      "希望不要太满。",
      "候选课表",
      "只有「可选目录课余量不足」与「计划内时间冲突」是硬事实",
      "force",
    ]) {
      expect(system.content).toContain(expected);
    }
  });

  it("读取计划设置失败时回退默认提示词", async () => {
    const failingStore = {
      getSettings: async () => {
        throw new Error("boom");
      },
      renamePlan: harness.planStore.renamePlan.bind(harness.planStore),
      deletePlan: harness.planStore.deletePlan.bind(harness.planStore),
    };
    let captured: ChatPayload | null = null;
    harness.setStream((_provider, payload) => {
      captured = payload;
      return (async function* () {
        yield { type: "content", text: "好的" } as NormalizedChunk;
        yield { type: "finish", reason: "stop" } as NormalizedChunk;
      })();
    });
    const deps = { ...harness.deps, planStore: failingStore };

    const events = await collect(
      startChat(CID, "conv-fallback", "你好", { deps }),
    );

    expect(names(events).at(-1)).toBe("done");
    const conversation = getConversation(CID, "conv-fallback")!;
    expect(conversation.system_prompt).toBe(
      "你是四川大学选课辅助助手。你只能操作本地的模拟课表，绝不能执行真实选课、退课或抢课。需要课程、计划、指标或优化信息时，优先调用提供的工具，不要臆测。信息不足或需要在多个方案之间取舍时，先调用 ask_user 向用户提问。所有计划修改都可以通过版本历史回滚；回答简洁、准确，使用中文。",
    );
    expect(conversation.system_prompt).not.toContain("USER_PREFERENCES");
    expect(
      (captured!.messages[0] as { content: string }).content,
    ).toBe(conversation.system_prompt);
  });

  it("多工具调用且参数跨片累积", async () => {
    const roundOne = toolRound(
      ["call_list", "plan_list", ["{}"]],
      ["call_create", "plan_create", ['{"na', 'me": "AI 计划"}']],
    );
    const stream = scriptedStream([roundOne, textRound("已创建计划")]);
    harness.setStream(stream);

    const events = await collect(
      startChat(CID, "conv-tools", "新建一个计划", { deps: harness.deps }),
    );

    const eventNames = names(events);
    expect(eventNames.filter((name) => name === "tool_call")).toHaveLength(2);
    expect(eventNames.filter((name) => name === "tool_result")).toHaveLength(
      2,
    );
    expect(eventNames.at(-1)).toBe("done");
    const toolCalls = events.filter((event) => event.event === "tool_call");
    expect(toolCalls.map((event) => event.data.name)).toEqual([
      "plan_list",
      "plan_create",
    ]);
    expect(toolCalls[1]!.data.arguments).toEqual({ name: "AI 计划" });

    const plans = await harness.planTools.listPlans(CID);
    expect(plans.map((plan) => plan.name)).toEqual(["AI 计划"]);
    const conversation = getConversation(CID, "conv-tools")!;
    expect(conversation.active_plan_id).toBe(plans[0]!.id);
  });

  it("工具轮次不设上限", async () => {
    const rounds = Array.from({ length: 13 }, () =>
      toolRound(["call_list", "plan_list", ["{}"]]),
    );
    const stream = scriptedStream([...rounds, textRound("完成")]);
    harness.setStream(stream);

    const events = await collect(
      startChat(CID, "conv-rounds", "一直调用工具", { deps: harness.deps }),
    );

    expect(names(events).at(-1)).toBe("done");
    expect(names(events).filter((name) => name === "tool_call")).toHaveLength(
      13,
    );
    expect(stream.calls).toBe(14);
  });

  it("ask_user 暂停后回答恢复", async () => {
    const stream = scriptedStream([askRound("选择偏好？"), textRound("明白")]);
    harness.setStream(stream);
    const first = await collect(
      startChat(CID, "conv-ask", "帮我选课", { deps: harness.deps }),
    );
    expect(names(first)).toContain("ask_user");
    expect(names(first)).not.toContain("done");
    const conversation = getConversation(CID, "conv-ask")!;
    expect(conversation.pending).not.toBeNull();
    expect(conversation.pending!.question).toBe("选择偏好？");

    const [updated, pending] = await prepareAnswer(CID, "conv-ask");
    expect(updated.pending).toBeNull();

    const resumed = await collect(
      resumeChat(CID, "conv-ask", pending, { option_ids: ["evening"], text: "", discuss: false }, {
        deps: harness.deps,
      }),
    );
    expect(resumed[0]!.data.resumed).toBe(true);
    expect(names(resumed).at(-1)).toBe("done");
    const toolMessages = conversation.messages.filter(
      (message) => message.role === "tool",
    );
    expect(
      toolMessages.some(
        (message) => message.tool_call_id === "call_ask_1",
      ),
    ).toBe(true);
  });

  it("重复回答冲突", async () => {
    const stream = scriptedStream([askRound(), textRound()]);
    harness.setStream(stream);
    await collect(
      startChat(CID, "conv-dup", "开始", { deps: harness.deps }),
    );
    await prepareAnswer(CID, "conv-dup");

    await expect(prepareAnswer(CID, "conv-dup")).rejects.toBeInstanceOf(
      AgentConversationConflict,
    );
  });

  it("并发回答只有一个成功", async () => {
    const stream = scriptedStream([askRound(), textRound()]);
    harness.setStream(stream);
    await collect(
      startChat(CID, "conv-race", "开始", { deps: harness.deps }),
    );

    const results = await Promise.allSettled([
      prepareAnswer(CID, "conv-race"),
      prepareAnswer(CID, "conv-race"),
    ]);
    const conflicts = results.filter(
      (item) =>
        item.status === "rejected" &&
        item.reason instanceof AgentConversationConflict,
    );
    const successes = results.filter((item) => item.status === "fulfilled");
    expect(conflicts).toHaveLength(1);
    expect(successes).toHaveLength(1);
  });

  it("discuss 关闭问题并继续讨论", async () => {
    const stream = scriptedStream([
      askRound("是否接受早八？"),
      textRound("我们继续讨论"),
    ]);
    harness.setStream(stream);
    await collect(startChat(CID, "conv-discuss", "帮我", { deps: harness.deps }));
    const [conversation, pending] = await prepareAnswer(
      CID,
      "conv-discuss",
    );

    const events = await collect(
      resumeChat(
        CID,
        "conv-discuss",
        pending,
        { option_ids: [], text: "早八太痛苦了", discuss: true },
        { deps: harness.deps },
      ),
    );
    expect(names(events).at(-1)).toBe("done");
    expect(conversation.pending).toBeNull();
    const userMessages = conversation.messages.filter(
      (message) => message.role === "user",
    );
    expect(
      userMessages.some((message) =>
        message.content?.includes("关于问题「是否接受早八？」"),
      ),
    ).toBe(true);
  });

  it("未配置上游时返回可读错误且不含 Key", async () => {
    const other = "client-ai-agent-noprovider";
    const events = await collect(
      startChat(other, "conv-none", "你好", { deps: harness.deps }),
    );
    expect(names(events)).toEqual(["error"]);
    expect(String(events[0]!.data.message)).toContain("未配置可用的 AI 上游");
    expect(JSON.stringify(events)).not.toContain(FAKE_KEY);
  });

  it("上游不支持 tools 时返回可读错误", async () => {
    harness.setStream(
      raisingStream(
        new AgentUpstreamError(
          "上游不支持原生 tools（本工具不做 JSON 降级），请更换支持 tool calling 的模型",
        ),
      ),
    );
    const events = await collect(
      startChat(CID, "conv-notools", "你好", { deps: harness.deps }),
    );
    expect(names(events).at(-1)).toBe("error");
    expect(String(events.at(-1)!.data.message)).toContain("不支持原生 tools");
    expect(JSON.stringify(events)).not.toContain(FAKE_KEY);
  });

  it("历史完整保留不截断", async () => {
    const conversation = prepareChat(CID, "conv-trim");
    conversation.messages = [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2" },
      { role: "user", content: "u3" },
      { role: "assistant", content: "a3" },
    ];
    const stream = scriptedStream([textRound("a4")]);
    harness.setStream(stream);

    await collect(
      startChat(CID, "conv-trim", "u4", { deps: harness.deps }),
    );

    expect(conversation.messages[0]!.content).toBe("u1");
    expect(conversation.messages[5]!.content).toBe("a3");
    expect(conversation.messages.at(-1)!.content).toBe("a4");
    expect(conversation.messages).toHaveLength(8);
  });

  it("plan_optimize apply=true 生成版本化写回", async () => {
    const plan = await harness.planStore.createPlan(CID, "优化目标");
    harness.setCourses([
      courseInfoSchema.parse({
        course_code: "MATH101",
        seq_code: "01",
        name: "高等数学",
        credit: 3.0,
        week_desc: "1-16周",
        remaining: 10,
        time_slots: [{ weekday: 1, start_period: 1, duration: 2 }],
      }),
    ]);

    const result = await executeTool(context(), "plan_optimize", {
      plan_id: plan.id,
      apply: true,
      candidate_limit: 10,
    });

    expect(result.error).toBeUndefined();
    expect(result.applied).toBe(true);
    const stored = await harness.planStore.getPlan(CID, plan.id);
    expect(stored!.items.map((item) => item.course_code)).toEqual(["MATH101"]);
    const versions = await harness.planStore.listVersions(CID, plan.id);
    expect(versions[0]!.source).toBe("ai");
  });

  it("plan_optimize 未 apply 不写计划", async () => {
    const plan = await harness.planStore.createPlan(CID, "只读优化");
    harness.setCourses([
      courseInfoSchema.parse({
        course_code: "PHYS101",
        seq_code: "01",
        name: "大学物理",
        credit: 3.0,
        week_desc: "1-16周",
        remaining: 5,
        time_slots: [{ weekday: 2, start_period: 3, duration: 2 }],
      }),
    ]);

    const result = await executeTool(context(), "plan_optimize", {
      plan_id: plan.id,
      apply: false,
    });

    expect(result.applied).toBe(false);
    const stored = await harness.planStore.getPlan(CID, plan.id);
    expect(stored!.items).toEqual([]);
  });

  it("search_courses 接受 slots 并按课程位置过滤", async () => {
    harness.setCourses([
      courseInfoSchema.parse({
        course_code: "S1",
        seq_code: "01",
        name: "格内课程",
        credit: 2.0,
        time_slots: [{ weekday: 1, start_period: 1, duration: 2 }],
      }),
      courseInfoSchema.parse({
        course_code: "S2",
        seq_code: "01",
        name: "跨格课程",
        credit: 2.0,
        time_slots: [{ weekday: 1, start_period: 2, duration: 2 }],
      }),
    ]);

    const result = await executeTool(context("conv-slots"), "search_courses", {
      slots: [
        { weekday: 1, period: 1 },
        { weekday: 1, period: 2 },
      ],
    });

    const courses = result.courses as Array<Record<string, unknown>>;
    expect(courses.map((course) => course.course_code)).toEqual(["S1"]);
  });

  it("未登录时课程检索返回工具错误", async () => {
    const result = await executeTool(
      context("conv-search", { loggedIn: false }),
      "search_courses",
      { keyword: "数学" },
    );
    expect(String(result.error)).toContain("需要登录教务系统");
  });
});

// ── 人数刷新与同步工具 ───────────────────────────────────────

describe("人数刷新与同步工具", () => {
  function course(code: string, enrolled = 0): CourseInfo {
    return courseInfoSchema.parse({
      course_code: code,
      seq_code: "01",
      name: code,
      credit: 2.0,
      time_slots: [{ weekday: 1, start_period: 1, duration: 2 }],
      capacity: 50,
      enrolled,
      remaining: 50 - enrolled,
    });
  }

  it("search_courses 附带人数新鲜度与 12 小时提示", async () => {
    const courses = [course("A1", 1)];
    harness.setCourses(courses);

    const stale = await executeTool(
      context("conv-fresh-stale"),
      "search_courses",
      {},
    );
    expect(stale.stale).toBe(true);
    expect(stale.enrollments_updated_at).toBeNull();
    expect(String(stale.stale_hint)).toContain("12 小时");

    await harness.courseCache.set("free", courses, undefined, Date.now());
    const fresh = await executeTool(
      context("conv-fresh-ok"),
      "search_courses",
      {},
    );
    expect(fresh.stale).toBe(false);
    expect(typeof fresh.enrollments_updated_at).toBe("number");
    expect(fresh.stale_hint).toBeUndefined();
  });

  it("refresh_enrollments 只刷新指定课程并返回裁剪摘要", async () => {
    const courses = [course("A1", 1), course("A2", 2)];
    harness.setCourses(courses);
    await harness.courseCache.set("free", courses);
    const callsBefore = harness.refreshCalls();

    const result = await executeTool(
      context("conv-refresh"),
      "refresh_enrollments",
      { course_codes: ["A1"] },
    );

    expect(result).toMatchObject({
      mode: "free",
      updated: 1,
      failed: 0,
      total: 1,
      stale: false,
    });
    expect(result).not.toHaveProperty("courses");
    expect(harness.refreshCalls()).toBe(callsBefore + 1);
    const stored = await harness.courseCache.get("free");
    expect(stored!.find((item) => item.course_code === "A1")!.enrolled).toBe(9);
    expect(stored!.find((item) => item.course_code === "A2")!.enrolled).toBe(2);
  });

  it("course_codes 超过 500 返回错误且不触发刷新", async () => {
    const codes = Array.from({ length: 501 }, (_, index) => `C${index}`);
    const callsBefore = harness.refreshCalls();
    const result = await executeTool(
      context("conv-refresh-max"),
      "refresh_enrollments",
      { course_codes: codes },
    );
    expect(String(result.error)).toContain("500");
    expect(harness.refreshCalls()).toBe(callsBefore);
  });

  it("sync_courses 同步并刷新，不返回课程明细", async () => {
    const courses = [course("A1", 1), course("A2", 2)];
    harness.setCourses(courses);
    await harness.courseCache.set("free", courses);

    const result = await executeTool(
      context("conv-sync"),
      "sync_courses",
      { mode: "free" },
    );
    expect(result).toMatchObject({
      mode: "free",
      total: 2,
      updated: 2,
      failed: 0,
      stale: false,
    });
    expect(result).not.toHaveProperty("courses");

    const noRefresh = await executeTool(
      context("conv-sync-off"),
      "sync_courses",
      { refresh_enrollments: false },
    );
    expect(noRefresh).toMatchObject({ updated: 0, failed: 0, total: 2 });
    expect(noRefresh).not.toHaveProperty("courses");
  });

  it("非法 mode 返回可读错误", async () => {
    const result = await executeTool(
      context("conv-mode"),
      "sync_courses",
      { mode: "bad" },
    );
    expect(String(result.error)).toContain("mode");
  });
});

// ── AI 恒定只读边界 ─────────────────────────────────────────

describe("AI 恒定只读写路径全部拒绝", () => {
  function constantItem(code = "C1"): ReturnType<typeof planItemSchema.parse> {
    return planItemSchema.parse({
      course_code: code,
      seq_code: "01",
      name: `恒定课程${code}`,
      credit: 3.0,
      source: "schedule",
      time_slots: [{ weekday: 1, start_period: 1, duration: 2 }],
    });
  }

  async function seedConstant(): Promise<Plan> {
    const [created, plan] = await harness.planStore.createConstantPlan(CID, [
      constantItem(),
    ]);
    expect(created).toBe(true);
    return plan!;
  }

  it("恒定课表上的改名/删除/复制/增删改/优化/回滚/改类型被拒绝", async () => {
    const constant = await seedConstant();
    expect(constant.kind).toBe("constant");
    const ctx = context("conv-constant-write");
    const planId = constant.id;

    const cases: Array<[string, Record<string, unknown>]> = [
      ["plan_rename", { plan_id: planId, name: "新名字" }],
      ["plan_delete", { plan_id: planId }],
      ["plan_duplicate", { plan_id: planId }],
      [
        "plan_add_items",
        { plan_id: planId, items: [{ course_code: "A", seq_code: "01" }] },
      ],
      [
        "plan_remove_items",
        { plan_id: planId, items: [{ course_code: "C1", seq_code: "01" }] },
      ],
      [
        "plan_replace_item",
        {
          plan_id: planId,
          old_course_code: "C1",
          old_seq_code: "01",
          new_course_code: "B",
          new_seq_code: "01",
        },
      ],
      [
        "plan_patch_item",
        { plan_id: planId, course_code: "C1", seq_code: "01", locked: true },
      ],
      ["plan_optimize", { plan_id: planId, apply: true }],
      [
        "plan_restore_version",
        { plan_id: planId, version_id: "missing-version" },
      ],
      ["plan_set_kind", { plan_id: planId, kind: "temporary" }],
    ];

    for (const [name, args] of cases) {
      const result = await executeTool(ctx, name, args);
      expect(result.error, `${name} 应被拒绝`).toBeTruthy();
      expect(String(result.error)).toContain("恒定");
    }

    // 恒定课表本身未被改动。
    const stored = await harness.planStore.getConstantPlan(CID);
    expect(stored!.items.map((item) => item.course_code)).toEqual(["C1"]);
  });

  it("候选方案中的恒定课程拒绝 AI 删除/patch/替换/整体替换/回滚", async () => {
    await seedConstant();
    const candidate = await harness.planStore.createPlan(CID, "候选方案");
    expect(candidate.items[0]!.constant).toBe(true);
    const ctx = context("conv-constant-item");
    const planId = candidate.id;

    const cases: Array<[string, Record<string, unknown>]> = [
      [
        "plan_remove_items",
        { plan_id: planId, items: [{ course_code: "C1", seq_code: "01" }] },
      ],
      [
        "plan_patch_item",
        { plan_id: planId, course_code: "C1", seq_code: "01", required: true },
      ],
      [
        "plan_replace_item",
        {
          plan_id: planId,
          old_course_code: "C1",
          old_seq_code: "01",
          new_course_code: "B",
          new_seq_code: "01",
        },
      ],
      [
        "plan_add_items",
        {
          plan_id: planId,
          items: [{ course_code: "B", seq_code: "01" }],
          replace: true,
        },
      ],
    ];
    for (const [name, args] of cases) {
      const result = await executeTool(ctx, name, args);
      expect(result.error, `${name} 应被拒绝`).toBeTruthy();
      expect(String(result.error)).toContain("恒定");
    }

    const versions = await harness.planStore.listVersions(CID, planId);
    const restore = await executeTool(ctx, "plan_restore_version", {
      plan_id: planId,
      version_id: versions[0]!.version_id,
    });
    expect(String(restore.error)).toContain("恒定");

    // 恒定课程仍在候选方案中。
    const stored = await harness.planStore.getPlan(CID, planId);
    expect(stored!.items.find((item) => item.course_code === "C1")!.constant).toBe(
      true,
    );
  });

  it("AI 可新增临时方案、切换类型并清理临时方案", async () => {
    const ctx = context("conv-temp-lifecycle");

    const created = await executeTool(ctx, "plan_create", {
      name: "AI 草稿",
    });
    expect(created.error).toBeUndefined();
    expect(created.kind).toBe("temporary");
    expect(created.constant).toBeUndefined();

    const planId = String(created.plan_id);
    const converted = await executeTool(ctx, "plan_set_kind", {
      plan_id: planId,
      kind: "candidate",
    });
    expect(converted.error).toBeUndefined();
    expect(converted.kind).toBe("candidate");

    await harness.planStore.createPlan(CID, "另一个临时", [], "manual", "", "temporary");
    const cleaned = await executeTool(
      ctx,
      "plan_cleanup_temporary",
      {},
    );
    expect(cleaned.error).toBeUndefined();
    expect(cleaned.deleted).toBe(1);
    expect(Array.isArray(cleaned.plan_ids)).toBe(true);
    expect(ctx.conversation.active_plan_id).toBe(planId);
  });

  it("AI 不能把计划改为恒定或非法类型", async () => {
    const candidate = await harness.planStore.createPlan(CID, "候选");
    const result = await executeTool(context("conv-kind-invalid"), "plan_set_kind", {
      plan_id: candidate.id,
      kind: "constant",
    });
    expect(String(result.error)).toContain("恒定");
  });
});

// ── 评价库工具 ───────────────────────────────────────────────

describe("评价库工具", () => {
  it("未启用时返回可读错误不抛异常", async () => {
    harness.setRatings(null);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["search_teacher_ratings", { keyword: "吴" }],
      ["get_teacher_rating", { name: "吴永超" }],
      ["get_course_ratings", { course_name: "军事理论" }],
      ["search_reviews", { keyword: "给分" }],
    ];
    const ctx = context("conv-ratings");
    for (const [name, args] of calls) {
      const result = await executeTool(ctx, name, args);
      expect(result).toEqual({ error: "评价数据未导入或未启用" });
    }
  });

  it("教师搜索结果包含分布", async () => {
    harness.setRatings(makeRatingData());
    const result = await executeTool(
      context("conv-ratings"),
      "search_teacher_ratings",
      { keyword: "吴永超" },
    );
    expect(result.count).toBe(1);
    const teacher = (result.teachers as Array<Record<string, unknown>>)[0]!;
    expect(teacher.name).toBe("吴永超");
    expect(teacher.avg_rate).toBe(4.5);
    expect(teacher.check_dist).toEqual({ "10": 1, "80": 1 });
    expect(teacher.score_dist).toEqual({ "40": 1, "50": 1 });
    expect(teacher.exam_dist).toEqual({ "20": 2 });
  });

  it("教师详情按时间倒序返回最近评价", async () => {
    harness.setRatings(makeRatingData());
    const result = await executeTool(
      context("conv-ratings"),
      "get_teacher_rating",
      { name: "吴永超", college: "马克思主义学院" },
    );
    expect(result.name).toBe("吴永超");
    expect(result.evaluation_total).toBe(2);
    const reviews = result.recent_reviews as Array<Record<string, unknown>>;
    expect(reviews).toHaveLength(2);
    expect(reviews[0]!.description).toBe(
      "老师人很好，上课回答问题可以加分。",
    );
    expect((result.courses as unknown[]).length).toBe(1);
  });

  it("课程评价不返回考勤分布", async () => {
    harness.setRatings(makeRatingData());
    const result = await executeTool(
      context("conv-ratings"),
      "get_course_ratings",
      { course_name: "习近平新时代中国特色社会主义思想概论" },
    );
    expect(result.display_name).toBe(
      "习近平新时代中国特色社会主义思想概论",
    );
    expect(result.avg_rate).toBe(4.5);
    expect(result.teacher_count).toBe(1);
    const teachers = result.teachers as Array<Record<string, unknown>>;
    expect(teachers[0]!.name).toBe("吴永超");
    expect(result).not.toHaveProperty("check_dist");
    expect((result.recent_reviews as unknown[]).length).toBe(2);
  });

  it("评价检索匹配正文并支持过滤", async () => {
    harness.setRatings(makeRatingData());
    const ctx = context("conv-ratings");
    const allHits = await executeTool(ctx, "search_reviews", {
      keyword: "老师",
    });
    const teacherHits = await executeTool(ctx, "search_reviews", {
      keyword: "老师",
      teacher: "吴永超",
    });
    const courseHits = await executeTool(ctx, "search_reviews", {
      keyword: "老师",
      course: "习近平新时代中国特色社会主义思想概论",
    });
    const miss = await executeTool(ctx, "search_reviews", {
      keyword: "不存在的词",
    });
    expect(allHits.count).toBe(1);
    expect(
      (allHits.reviews as Array<Record<string, unknown>>)[0]!.rate,
    ).toBe(5.0);
    expect(teacherHits.count).toBe(1);
    expect(courseHits.count).toBe(1);
    expect(miss.count).toBe(0);
  });
});

// ── 上游错误分类与工具轮次规范化 ─────────────────────────────

describe("上游错误分类与工具轮次规范化", () => {
  it("普通 400 参数错误不再误判为不支持原生 tools", () => {
    const message = classifyHttpError(
      400,
      '{"error":{"message":"Invalid tools parameter"}}',
    );
    expect(message).not.toContain("不支持原生 tools");
    expect(message).toContain("上游请求被拒绝");
    expect(message).toContain("Invalid tools parameter");
  });

  it("明确不支持 tools 时仍返回不支持提示", () => {
    expect(
      classifyHttpError(400, '{"error":{"message":"tools is not supported"}}'),
    ).toContain("不支持原生 tools");
    expect(
      classifyHttpError(
        422,
        '{"error":{"message":"function calling does not support here"}}',
      ),
    ).toContain("不支持原生 tools");
  });

  it("422 普通错误按上游请求被拒绝处理", () => {
    const message = classifyHttpError(
      422,
      '{"error":{"message":"Invalid tools parameter"}}',
    );
    expect(message).toContain("上游请求被拒绝");
    expect(message).not.toContain("不支持原生 tools");
  });

  it("401/403/404/429 语义保持不变", () => {
    expect(classifyHttpError(401, "")).toContain("认证失败");
    expect(classifyHttpError(403, "")).toContain("拒绝访问");
    expect(classifyHttpError(404, "")).toContain("接口不存在");
    expect(classifyHttpError(429, "")).toContain("限流");
  });

  it("错误摘要脱敏并截断", () => {
    const summary = classifyHttpError(
      400,
      '{"error":{"message":"Authorization: Bearer secret-key-value is invalid"}}',
    );
    expect(summary).toContain("上游请求被拒绝");
    expect(summary).not.toContain("secret-key-value");
  });

  it("规范化空 arguments 并丢弃缺失 tool_call_id 的 tool 消息", () => {
    const normalized = normalizeToolTurnMessages([
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "plan_list", arguments: "" },
          },
          {
            id: "call_2",
            type: "function",
            function: { name: "plan_get", arguments: '{"plan_id":"p1"}' },
          },
        ],
      },
      { role: "tool", content: '{"ok":true}' },
      { role: "tool", tool_call_id: "call_1", content: "{}" },
    ]);

    expect(normalized).toHaveLength(2);
    const assistant = normalized[0] as {
      role: string;
      content?: unknown;
      tool_calls: Array<{ function: { arguments: string } }>;
    };
    expect(assistant.role).toBe("assistant");
    expect(assistant.content).toBeUndefined();
    expect(assistant.tool_calls.map((call) => call.function.arguments)).toEqual([
      "{}",
      '{"plan_id":"p1"}',
    ]);
    expect(normalized[1]).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "{}",
    });
  });

  it("规范化把非字符串 tool content 转为字符串", () => {
    const normalized = normalizeToolTurnMessages([
      {
        role: "tool",
        tool_call_id: "call_1",
        content: null,
      },
    ]);
    expect(normalized[0]).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "",
    });
  });
});

// ── 工具注册表 ───────────────────────────────────────────────

describe("工具注册表", () => {
  it("不含真实选课/抢课能力", () => {
    for (const name of TOOL_NAMES) {
      const lowered = name.toLowerCase();
      expect(lowered).not.toContain("select");
      expect(lowered).not.toContain("grab");
    }
    for (const required of [
      "search_courses",
      "refresh_enrollments",
      "sync_courses",
      "get_course_detail",
      "search_teacher_ratings",
      "get_teacher_rating",
      "get_course_ratings",
      "search_reviews",
      "plan_list",
      "plan_create",
      "plan_set_kind",
      "plan_cleanup_temporary",
      "plan_add_items",
      "plan_get",
      "plan_metrics",
      "plan_optimize",
      "plan_list_versions",
      "plan_restore_version",
      "ask_user",
    ]) {
      expect(TOOL_NAMES).toContain(required);
    }
  });

  it("search_courses 描述指向评价工具", () => {
    const spec = TOOL_SPECS.find(
      (item) => item.function.name === "search_courses",
    )!;
    for (const name of [
      "search_teacher_ratings",
      "get_teacher_rating",
      "get_course_ratings",
      "search_reviews",
    ]) {
      expect(spec.function.description).toContain(name);
    }
  });

  it("刷新工具描述包含 12 小时过期提示", () => {
    for (const name of ["refresh_enrollments", "sync_courses"]) {
      const spec = TOOL_SPECS.find((item) => item.function.name === name)!;
      expect(spec.function.description).toContain("12 小时");
      expect(spec.function.description).toContain("stale=true");
      expect(spec.function.description).toContain("不要用过期数据下结论");
    }
  });

  it("发送给上游的 schema 不含内部 handler", () => {
    for (const schema of toolSchemas()) {
      expect(schema).not.toHaveProperty("_handler");
      expect(schema.type).toBe("function");
    }
  });

  it("HTTP 错误分类安全且可读", () => {
    expect(classifyHttpError(401, '{"error":"bad key"}')).toContain(
      "认证失败",
    );
    expect(classifyHttpError(400, "tools are not supported")).toContain(
      "不支持原生 tools",
    );
    expect(classifyHttpError(429, "")).toContain("限流");
  });
});
