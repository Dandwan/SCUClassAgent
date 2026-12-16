"""
AI Agent 循环（任务 006 s4）

职责：

- 以 OpenAI 兼容协议调用当前启用上游的 ``/chat/completions``，**仅使用原生
  tools** 与流式响应；上游不支持 tools 时明确报错，不降级为 JSON 模式。
- 维护按 ``(client_id, conversation_id)`` 隔离的内存会话：消息、当前计划、
  pending 问题、最近工具结果；提供重置。
- 工具注册表为硬编码白名单，只含课程检索、模拟计划、分析/指标/优化、版本、
  教师评价库查询（任务 010 s11）与 ``ask_user``；**不含任何真实选课/抢课能力**
  （模块加载时自检）。
- ``ask_user`` 暂停：保存 pending tool_call 与会话，发出 ``ask_user`` 事件后结束
  本次流；answer 端点恢复循环。重复/并发回答抛 409。
- 工具结果裁剪由常量约束；工具轮次与对话历史均不设人为上限，由上游模型
  自身的上下文窗口自然约束。
- 上游未配置/未启用/不支持 tools/401/429/超时 → 可读的 ``AgentError``；错误信息
  与日志不包含 API Key。

事件字典格式：``{"event": <name>, "data": {...}}``，由 ``routers/ai.py`` 序列化为
SSE。事件类型：``start``、``delta``、``tool_call``、``tool_result``、``ask_user``、
``done``、``error``。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, List, Optional, Tuple

import httpx
from pydantic import BaseModel, Field

from ai import providers
from ai.crypto import CryptoError
from ai.prompt import build_system_prompt
from ai.providers import ActiveProvider
from config import settings
from models.schemas import (
    CourseQuery,
    OptimizeConstraints,
    OptimizeRequest,
    Plan,
    PlanItem,
    PlanItemAddRequest,
    PlanItemReplaceRequest,
)
from plans import store
from plans import tools as plans_tools
from plans.course_resolver import resolve_plan_item
from ratings.matcher import match_course
from ratings.normalize import norm_course_name, normalize_name
from ratings.store import get_store

logger = logging.getLogger(__name__)

# 单个工具结果写入上下文的最大字符数；超出时改为截断说明，避免上下文膨胀。
MAX_TOOL_RESULT_CHARS = 8000
# 课程检索结果回传给模型的最大条数。
MAX_SEARCH_RESULTS = 30
# 评价搜索/教师课程列表回传给模型的最大条数。
MAX_RATING_RESULTS = 20
# 单个评价档案随工具返回的最近评价条数。
MAX_RATING_DETAIL_EVALS = 10
# 单条评价正文回传给模型的最大字符数。
MAX_REVIEW_CHARS = 300
# 事件中回显的工具结果最大字符数。
MAX_EVENT_RESULT_CHARS = 4000
# 会话中保留的最近工具结果条数。
MAX_RECENT_TOOL_RESULTS = 10
# 上游请求超时（秒）。
REQUEST_TIMEOUT = 60.0
CONNECT_TIMEOUT = 10.0


# ── 异常 ─────────────────────────────────────────────────────


class AgentError(Exception):
    """可安全展示给前端的 Agent 错误（不包含 Key、堆栈）。"""

    def __init__(self, message: str, status_code: int = 400) -> None:
        self.message = message
        self.status_code = status_code
        super().__init__(message)


class AgentConversationNotFound(AgentError):
    def __init__(self, message: str = "会话不存在或已重置") -> None:
        super().__init__(message, status_code=404)


class AgentConversationConflict(AgentError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=409)


class AgentUpstreamError(AgentError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=502)


# ── 数据契约 ─────────────────────────────────────────────────


class AskUserAnswer(BaseModel):
    """ask_user 的回答：选项、自由文本或「聊聊这一点」。"""

    option_ids: List[str] = Field(default_factory=list, description="选中的选项 ID")
    text: str = Field("", max_length=4000, description="自由输入文本")
    discuss: bool = Field(False, description="为 true 时关闭问题并转为讨论")


@dataclass
class PendingQuestion:
    """一次待回答的 ask_user 调用（含同批尚未执行的后续 tool_calls）。"""

    tool_call_id: str
    question: str
    options: List[dict] = field(default_factory=list)
    allow_multiple: bool = False
    context: str = ""
    followups: List[dict] = field(default_factory=list)


@dataclass
class Conversation:
    """一个内存会话。"""

    client_id: str
    conversation_id: str
    messages: List[dict] = field(default_factory=list)
    active_plan_id: Optional[str] = None
    # 会话开始时按 client_id 注入的系统提示词（含基本要求）；空时回退配置默认。
    system_prompt: str = ""
    pending: Optional[PendingQuestion] = None
    recent_tool_results: List[dict] = field(default_factory=list)
    updated_at: float = field(default_factory=time.time)


# (client_id, conversation_id) → Conversation
_SESSIONS: Dict[Tuple[str, str], Conversation] = {}


def _key(client_id: str, conversation_id: str) -> Tuple[str, str]:
    return (client_id, conversation_id)


def get_conversation(
    client_id: str, conversation_id: str
) -> Optional[Conversation]:
    return _SESSIONS.get(_key(client_id, conversation_id))


def reset_conversation(client_id: str, conversation_id: str) -> bool:
    """清空会话（含 pending 问题）；返回是否存在。"""
    return _SESSIONS.pop(_key(client_id, conversation_id), None) is not None


def prepare_chat(client_id: str, conversation_id: str) -> Conversation:
    """开始新一轮对话前校验状态；存在 pending 问题时抛 409。"""
    conversation = _SESSIONS.get(_key(client_id, conversation_id))
    if conversation is None:
        conversation = Conversation(
            client_id=client_id, conversation_id=conversation_id
        )
        _SESSIONS[_key(client_id, conversation_id)] = conversation
    if conversation.pending is not None:
        raise AgentConversationConflict(
            "当前会话有待回答的问题，请先回答或选择「聊聊这一点」"
        )
    conversation.updated_at = time.time()
    return conversation


async def prepare_answer(
    client_id: str, conversation_id: str
) -> Tuple[Conversation, PendingQuestion]:
    """原子地消费 pending 问题；不存在抛 404，重复/并发回答抛 409。"""
    conversation = _SESSIONS.get(_key(client_id, conversation_id))
    if conversation is None:
        raise AgentConversationNotFound()
    pending = conversation.pending
    if pending is None:
        raise AgentConversationConflict("当前没有待回答的问题（可能已被回答）")
    # 检查与清除之间没有 await，事件循环内原子。
    conversation.pending = None
    conversation.updated_at = time.time()
    return conversation, pending


# ── 工具注册表 ───────────────────────────────────────────────


def _obj(
    properties: Dict[str, Any], required: Optional[List[str]] = None
) -> dict:
    schema: dict = {"type": "object", "properties": properties}
    if required:
        schema["required"] = required
    return schema


_STR = {"type": "string"}
_INT = {"type": "integer"}
_BOOL = {"type": "boolean"}
_NUM = {"type": "number"}

_ITEM_SCHEMA = _obj(
    {
        "course_code": _STR,
        "seq_code": _STR,
        "force": _BOOL,
    },
    required=["course_code"],
)

_CONSTRAINTS_SCHEMA = _obj(
    {
        "forbidden_periods": {
            "type": "object",
            "additionalProperties": {"type": "array", "items": _INT},
        },
        "max_early": _INT,
        "max_late": _INT,
        "min_credit": _NUM,
        "max_credit": _NUM,
        "preferred_categories": {"type": "array", "items": _STR},
        "preferred_keywords": {"type": "array", "items": _STR},
        "weights": {"type": "object", "additionalProperties": _NUM},
    }
)

_ASK_OPTIONS_SCHEMA = {
    "type": "array",
    "items": _obj(
        {"id": _STR, "label": _STR, "description": _STR},
        required=["id", "label"],
    ),
}


def _tool(
    name: str, description: str, parameters: dict, handler: Optional[Callable] = None
) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": parameters,
        },
        "_handler": handler,
    }


# 工具白名单：只涉及检索、模拟计划、分析/优化、版本与 ask_user。
# 禁止出现真实选课/抢课端点（见模块末尾自检）。
TOOL_SPECS: List[dict] = [
    _tool(
        "search_courses",
        "检索可选课程目录（只读）。可按关键词、教师、校区、院系、类别、星期、"
        "节次范围、学分、余量过滤。返回紧凑课程摘要，不含评价；需要评分、"
        "点名或给分信息时，另行调用 search_teacher_ratings、get_teacher_rating、"
        "get_course_ratings 或 search_reviews。需已登录教务系统。",
        _obj(
            {
                "keyword": _STR,
                "mode": _STR,
                "campus": _STR,
                "department": _STR,
                "course_category": _STR,
                "teacher": _STR,
                "weekdays": {"type": "array", "items": _INT},
                "period_from": _INT,
                "period_to": _INT,
                "min_credit": _NUM,
                "max_credit": _NUM,
                "only_available": _BOOL,
                "limit": _INT,
                "offset": _INT,
            }
        ),
    ),
    _tool(
        "get_course_detail",
        "查询单门课程（课程号 + 课序号）的详细信息（只读）。需已登录教务系统。",
        _obj({"course_code": _STR, "seq_code": _STR}, required=["course_code"]),
    ),
    _tool(
        "search_teacher_ratings",
        "在教师评价库中按教师姓名或学院关键词搜索（只读）。返回教师均分、"
        "评价数、点名/给分/考核分布；需要给分或点名偏好时使用。"
        "数据未导入时返回可读错误。",
        _obj({"keyword": _STR, "limit": _INT}, required=["keyword"]),
    ),
    _tool(
        "get_teacher_rating",
        "查询单个教师的评价档案与最近评价正文（只读）。name 为教师姓名，"
        "college 可指定标准学院以消歧。数据未导入时返回可读错误。",
        _obj({"name": _STR, "college": _STR}, required=["name"]),
    ),
    _tool(
        "get_course_ratings",
        "查询课程评价（只读）。返回课程均分、评价数、任课教师与最近评价；"
        "teacher 可缩小到某位教师。课程只展示给分与考核，不展示考勤频率。"
        "数据未导入时返回可读错误。",
        _obj({"course_name": _STR, "teacher": _STR}, required=["course_name"]),
    ),
    _tool(
        "search_reviews",
        "在脱敏评价正文中检索关键词（只读），可按教师或课程过滤；"
        "返回命中的评价条目。数据未导入时返回可读错误。",
        _obj(
            {"keyword": _STR, "teacher": _STR, "course": _STR, "limit": _INT},
            required=["keyword"],
        ),
    ),
    _tool(
        "plan_list",
        "列出当前用户的全部模拟计划（只读）。",
        _obj({}),
    ),
    _tool(
        "plan_create",
        "新建一个空的模拟计划并设为当前计划。",
        _obj({"name": _STR}, required=["name"]),
    ),
    _tool(
        "plan_duplicate",
        "复制指定模拟计划为副本，并设为当前计划。",
        _obj({"plan_id": _STR}, required=["plan_id"]),
    ),
    _tool(
        "plan_rename",
        "重命名指定模拟计划。",
        _obj({"plan_id": _STR, "name": _STR}, required=["plan_id", "name"]),
    ),
    _tool(
        "plan_delete",
        "删除指定模拟计划（模拟数据，不影响真实选课）。",
        _obj({"plan_id": _STR}, required=["plan_id"]),
    ),
    _tool(
        "plan_add_items",
        "向模拟计划批量加课（原子操作，生成版本快照）。"
        "replace=true 时用该列表替换计划内全部课程。需已登录教务系统解析课程。",
        _obj(
            {
                "plan_id": _STR,
                "items": {"type": "array", "items": _ITEM_SCHEMA},
                "replace": _BOOL,
            },
            required=["plan_id", "items"],
        ),
    ),
    _tool(
        "plan_remove_items",
        "从模拟计划批量删课（原子操作，生成版本快照）。",
        _obj(
            {
                "plan_id": _STR,
                "items": {
                    "type": "array",
                    "items": _obj(
                        {"course_code": _STR, "seq_code": _STR},
                        required=["course_code"],
                    ),
                },
            },
            required=["plan_id", "items"],
        ),
    ),
    _tool(
        "plan_replace_item",
        "用一门新课程替换模拟计划中的指定课程（原子操作，生成版本快照）。"
        "需已登录教务系统解析课程。",
        _obj(
            {
                "plan_id": _STR,
                "old_course_code": _STR,
                "old_seq_code": _STR,
                "new_course_code": _STR,
                "new_seq_code": _STR,
                "force": _BOOL,
            },
            required=["plan_id", "old_course_code", "new_course_code"],
        ),
    ),
    _tool(
        "plan_patch_item",
        "更新模拟计划中单门课程的锁定/必选/强制标记（生成版本快照）。",
        _obj(
            {
                "plan_id": _STR,
                "course_code": _STR,
                "seq_code": _STR,
                "locked": _BOOL,
                "required": _BOOL,
                "forced": _BOOL,
            },
            required=["plan_id", "course_code"],
        ),
    ),
    _tool(
        "plan_get",
        "读取指定模拟计划的完整课程列表，并设为当前计划。",
        _obj({"plan_id": _STR}, required=["plan_id"]),
    ),
    _tool(
        "plan_analyze",
        "对模拟计划做压力/概率分析（只读）。iterations 为蒙特卡洛次数（有上限）。",
        _obj({"plan_id": _STR, "iterations": _INT}, required=["plan_id"]),
    ),
    _tool(
        "plan_metrics",
        "计算模拟计划的派生指标：逐日占用、早/晚课、晚上无课、全天无课、总学分。",
        _obj({"plan_id": _STR, "week": _INT}, required=["plan_id"]),
    ),
    _tool(
        "plan_optimize",
        "按通用约束优化模拟计划：冲突/禁用时段/早晚课上限/学分上下限为硬约束，"
        "类别/关键词/热度代理按权重打分。apply=true 时通过版本化写入替换计划课程。"
        "需已登录教务系统获取候选课程。",
        _obj(
            {
                "plan_id": _STR,
                "candidate_limit": _INT,
                "constraints": _CONSTRAINTS_SCHEMA,
                "apply": _BOOL,
            },
            required=["plan_id"],
        ),
    ),
    _tool(
        "plan_list_versions",
        "列出模拟计划的版本历史（最新在前）。",
        _obj({"plan_id": _STR}, required=["plan_id"]),
    ),
    _tool(
        "plan_restore_version",
        "回滚模拟计划到指定版本；回滚本身生成一条新版本。",
        _obj({"plan_id": _STR, "version_id": _STR}, required=["plan_id", "version_id"]),
    ),
    _tool(
        "ask_user",
        "向用户提问并暂停本次回复。用于在多个可行方案之间取舍或缺少必要信息时；"
        "options 提供若干选项（id/label/description），用户也可自由输入或选择讨论。",
        _obj(
            {
                "question": _STR,
                "options": _ASK_OPTIONS_SCHEMA,
                "allow_multiple": _BOOL,
                "context": _STR,
            },
            required=["question"],
        ),
    ),
]

TOOL_NAMES: Tuple[str, ...] = tuple(
    spec["function"]["name"] for spec in TOOL_SPECS
)

# 运行时自检：白名单不得包含真实选课/抢课能力。
_FORBIDDEN_TOOL_MARKERS = ("select", "grab")
if any(
    marker in name.lower()
    for name in TOOL_NAMES
    for marker in _FORBIDDEN_TOOL_MARKERS
):
    raise RuntimeError("AI 工具注册表不得包含真实选课/抢课能力")


def tool_schemas() -> List[dict]:
    """返回可发送给上游的工具 schema（去掉内部 handler）。"""
    return [
        {
            "type": "function",
            "function": {
                "name": spec["function"]["name"],
                "description": spec["function"]["description"],
                "parameters": spec["function"]["parameters"],
            },
        }
        for spec in TOOL_SPECS
    ]


# ── 工具执行上下文 ───────────────────────────────────────────


@dataclass
class ToolContext:
    client_id: str
    conversation: Conversation
    jw_client_getter: Optional[
        Callable[[], Awaitable[Optional[httpx.AsyncClient]]]
    ] = None

    async def jw_client(self) -> Optional[httpx.AsyncClient]:
        if self.jw_client_getter is None:
            return None
        try:
            return await self.jw_client_getter()
        except Exception as exc:  # pragma: no cover - 网络/会话异常
            logger.warning("Failed to obtain JW client for AI tool: %s", exc)
            return None


# ── 工具实现 ─────────────────────────────────────────────────


def _login_hint() -> dict:
    return {
        "error": "需要登录教务系统才能完成该操作；模拟计划的其他工具仍可使用。"
    }


def _plan_brief(plan: Plan) -> dict:
    return {
        "plan_id": plan.id,
        "name": plan.name,
        "item_count": len(plan.items),
        "total_credit": round(sum(item.credit for item in plan.items), 2),
        "updated_at": plan.updated_at,
    }


def _item_brief(item: PlanItem) -> dict:
    return {
        "course_code": item.course_code,
        "seq_code": item.seq_code,
        "name": item.name,
        "teachers": item.teachers,
        "credit": item.credit,
        "time_slots": [slot.model_dump() for slot in item.time_slots],
        "campus": item.campus,
        "classroom": item.classroom,
        "course_category": item.course_category,
        "week_desc": item.week_desc,
        "remaining": item.remaining,
        "selectable": item.selectable,
        "select_reasons": item.select_reasons,
        "locked": item.locked,
        "required": item.required,
        "forced": item.forced,
    }


def _plan_detail(plan: Plan) -> dict:
    payload = _plan_brief(plan)
    payload["items"] = [_item_brief(item) for item in plan.items]
    return payload


def _activate(ctx: ToolContext, plan: Optional[Plan]) -> None:
    if plan is not None:
        ctx.conversation.active_plan_id = plan.id


async def _tool_search_courses(ctx: ToolContext, args: dict) -> dict:
    client = await ctx.jw_client()
    if client is None:
        return _login_hint()
    allowed = set(CourseQuery.model_fields)
    query = CourseQuery(
        **{key: value for key, value in args.items() if key in allowed}
    )
    courses = await plans_tools.search_courses(client, query)
    return {
        "count": len(courses),
        "courses": courses[:MAX_SEARCH_RESULTS],
        "truncated": len(courses) > MAX_SEARCH_RESULTS,
    }


async def _tool_get_course_detail(ctx: ToolContext, args: dict) -> dict:
    client = await ctx.jw_client()
    if client is None:
        return _login_hint()
    item = await resolve_plan_item(
        client,
        str(args.get("course_code", "")),
        str(args.get("seq_code", "")),
    )
    if item is None:
        return {"error": "未在可选课程目录或当前课表中找到该课程"}
    return _item_brief(item)


# ── 教师评价库（只读，任务 010 s11）────────────────────────


def _ratings_unavailable() -> dict:
    return {"error": "评价数据未导入或未启用"}


def _clamp_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        return default
    return max(minimum, min(value, maximum))


def _rating_stats(profile: dict) -> dict:
    stats = profile.get("stats")
    return stats if isinstance(stats, dict) else {}


def _rating_evaluation_count(profile: dict) -> int:
    stats = _rating_stats(profile)
    count = stats.get("evaluation_count")
    if isinstance(count, int) and not isinstance(count, bool):
        return count
    ids = profile.get("evaluation_ids")
    return len(ids) if isinstance(ids, list) else 0


def _rating_teacher_brief(profile: dict) -> dict:
    stats = _rating_stats(profile)
    course_count = stats.get("course_count")
    if not isinstance(course_count, int) or isinstance(course_count, bool):
        course_ids = profile.get("course_ids")
        course_count = len(course_ids) if isinstance(course_ids, list) else 0
    return {
        "key": str(profile.get("key") or ""),
        "name": str(profile.get("name") or ""),
        "college": str(profile.get("college") or ""),
        "avg_rate": stats.get("avg_rate"),
        "evaluation_count": _rating_evaluation_count(profile),
        "course_count": course_count,
        "check_dist": stats.get("check_dist") or {},
        "score_dist": stats.get("score_dist") or {},
        "exam_dist": stats.get("exam_dist") or {},
    }


def _rating_course_brief(profile: dict) -> dict:
    stats = _rating_stats(profile)
    course_count = stats.get("course_count")
    if not isinstance(course_count, int) or isinstance(course_count, bool):
        course_ids = profile.get("course_ids")
        course_count = len(course_ids) if isinstance(course_ids, list) else 0
    teachers = profile.get("teachers")
    return {
        "key": str(profile.get("key") or ""),
        "display_name": str(profile.get("display_name") or ""),
        "avg_rate": stats.get("avg_rate"),
        "evaluation_count": _rating_evaluation_count(profile),
        "course_count": course_count,
        "teacher_count": len(teachers) if isinstance(teachers, list) else 0,
        "rate_dist": stats.get("rate_dist") or {},
        "score_dist": stats.get("score_dist") or {},
        "exam_dist": stats.get("exam_dist") or {},
    }


def _rating_evaluation_brief(evaluation: dict, data) -> dict:
    teacher_names: List[str] = []
    teacher_keys = evaluation.get("teacher_keys")
    if isinstance(teacher_keys, list):
        for teacher_key in teacher_keys:
            if not isinstance(teacher_key, str):
                continue
            teacher = data.teachers_by_key.get(teacher_key)
            if isinstance(teacher, dict):
                name = str(teacher.get("name") or "")
                if name and name not in teacher_names:
                    teacher_names.append(name)
    description = str(evaluation.get("description") or "").strip()
    if len(description) > MAX_REVIEW_CHARS:
        description = description[: MAX_REVIEW_CHARS - 1] + "…"
    return {
        "course_name": str(evaluation.get("course_name") or ""),
        "teachers": teacher_names,
        "rate": evaluation.get("rate"),
        "check_probability": evaluation.get("check_probability"),
        "score": evaluation.get("score"),
        "exam_method": evaluation.get("exam_method"),
        "created_at": evaluation.get("created_at"),
        "description": description,
    }


def _rating_profile_evaluations(
    data, profile: dict, index: Optional[Dict[str, List[dict]]]
) -> List[dict]:
    ids = profile.get("evaluation_ids")
    if isinstance(ids, list) and ids:
        resolved = [
            data.evals_by_id[evaluation_id]
            for evaluation_id in ids
            if isinstance(evaluation_id, str)
            and evaluation_id in data.evals_by_id
        ]
        if resolved:
            return resolved
    key = profile.get("key")
    if index and isinstance(key, str):
        return list(index.get(key) or [])
    return []


def _rating_recent_evaluations(evaluations: List[dict], limit: int) -> List[dict]:
    ordered = sorted(
        evaluations,
        key=lambda item: (
            str(item.get("created_at") or ""),
            str(item.get("id") or ""),
        ),
        reverse=True,
    )
    return ordered[:limit]


def _find_teacher_profile(
    data, name: str, college: str = ""
) -> Optional[dict]:
    raw = str(name or "").strip()
    if not raw:
        return None
    normalized = normalize_name(raw) or raw
    candidates = [normalized]
    if normalized != raw:
        candidates.append(raw)
    college = str(college or "").strip()

    for candidate in candidates:
        if college:
            profile = data.teachers_by_key.get(f"{candidate}|{college}")
            if profile is not None:
                return profile
        profiles = data.teachers_by_name.get(candidate) or []
        if not profiles:
            continue
        if college:
            same_college = [
                profile
                for profile in profiles
                if str(profile.get("college") or "") == college
            ]
            if same_college:
                return max(
                    same_college,
                    key=lambda item: (
                        _rating_evaluation_count(item),
                        str(item.get("key") or ""),
                    ),
                )
        if len(profiles) == 1:
            return profiles[0]
        return max(
            profiles,
            key=lambda item: (
                _rating_evaluation_count(item),
                str(item.get("key") or ""),
            ),
        )
    return None


def _find_course_profile(
    data, course_name: str, teacher_name: str = ""
) -> Optional[dict]:
    teacher_profile = (
        _find_teacher_profile(data, teacher_name) if teacher_name else None
    )
    profile, _ = match_course(data, course_name, teacher_profile)
    if profile is not None:
        return profile

    needle = str(course_name or "").strip().casefold()
    if not needle:
        return None
    needle_norm = norm_course_name(str(course_name or ""))
    best: Optional[dict] = None
    best_count = -1
    for candidate in data.courses:
        key = str(candidate.get("key") or "")
        display_name = str(candidate.get("display_name") or "").casefold()
        base_name = str(candidate.get("base_name") or "").casefold()
        if not (
            (needle_norm and needle_norm in key)
            or (display_name and needle in display_name)
            or (base_name and needle in base_name)
        ):
            continue
        count = _rating_evaluation_count(candidate)
        if count > best_count:
            best = candidate
            best_count = count
    return best


async def _current_ratings_data():
    """惰性读取评价数据；未导入/未启用返回 None。"""
    return await asyncio.to_thread(get_store().get_data)


async def _tool_search_teacher_ratings(ctx: ToolContext, args: dict) -> dict:
    data = await _current_ratings_data()
    if data is None:
        return _ratings_unavailable()
    keyword = str(args.get("keyword") or "").strip().casefold()
    if not keyword:
        return {"error": "keyword 不能为空"}
    limit = _clamp_int(
        args.get("limit"), default=10, minimum=1, maximum=MAX_RATING_RESULTS
    )
    matched: List[dict] = []
    for profile in data.teachers:
        fields = [
            profile.get("name"),
            profile.get("college"),
            profile.get("same_name_group"),
        ]
        aliases = profile.get("aliases")
        if isinstance(aliases, list):
            fields.extend(aliases)
        if any(
            keyword in str(field).casefold()
            for field in fields
            if isinstance(field, str) and field
        ):
            matched.append(profile)
    matched.sort(
        key=lambda profile: (
            -_rating_evaluation_count(profile),
            str(profile.get("name") or ""),
            str(profile.get("key") or ""),
        )
    )
    page = matched[:limit]
    return {
        "count": len(matched),
        "teachers": [_rating_teacher_brief(profile) for profile in page],
        "truncated": len(matched) > limit,
    }


async def _tool_get_teacher_rating(ctx: ToolContext, args: dict) -> dict:
    data = await _current_ratings_data()
    if data is None:
        return _ratings_unavailable()
    name = str(args.get("name") or "").strip()
    if not name:
        return {"error": "name 不能为空"}
    profile = _find_teacher_profile(
        data, name, str(args.get("college") or "")
    )
    if profile is None:
        return {"error": "未找到该教师的评价档案"}
    evaluations = _rating_profile_evaluations(
        data, profile, data.evals_by_teacher_key
    )
    payload = _rating_teacher_brief(profile)
    courses = profile.get("courses")
    payload["courses"] = [
        {
            "name": str(course.get("name") or ""),
            "campus": str(course.get("campus") or ""),
            "rate": course.get("rate"),
        }
        for course in (courses if isinstance(courses, list) else [])
        if isinstance(course, dict)
    ][:MAX_RATING_RESULTS]
    payload["evaluation_total"] = len(evaluations)
    payload["recent_reviews"] = [
        _rating_evaluation_brief(evaluation, data)
        for evaluation in _rating_recent_evaluations(
            evaluations, MAX_RATING_DETAIL_EVALS
        )
    ]
    return payload


async def _tool_get_course_ratings(ctx: ToolContext, args: dict) -> dict:
    data = await _current_ratings_data()
    if data is None:
        return _ratings_unavailable()
    course_name = str(args.get("course_name") or "").strip()
    if not course_name:
        return {"error": "course_name 不能为空"}
    teacher_name = str(args.get("teacher") or "").strip()
    profile = _find_course_profile(data, course_name, teacher_name)
    if profile is None:
        return {"error": "未找到该课程的评价档案"}

    evaluations = _rating_profile_evaluations(
        data, profile, data.evals_by_course_key
    )
    if teacher_name:
        teacher_profile = _find_teacher_profile(data, teacher_name)
        if teacher_profile is not None:
            teacher_key = str(teacher_profile.get("key") or "")
            if teacher_key:
                evaluations = [
                    evaluation
                    for evaluation in evaluations
                    if teacher_key
                    in (evaluation.get("teacher_keys") or [])
                ]

    teachers = profile.get("teachers")
    payload = _rating_course_brief(profile)
    payload["teachers"] = [
        {
            "key": str(teacher.get("key") or ""),
            "name": str(teacher.get("name") or ""),
            "college": str(teacher.get("college") or ""),
        }
        for teacher in (teachers if isinstance(teachers, list) else [])
        if isinstance(teacher, dict)
    ][:MAX_RATING_RESULTS]
    payload["evaluation_total"] = len(evaluations)
    payload["recent_reviews"] = [
        _rating_evaluation_brief(evaluation, data)
        for evaluation in _rating_recent_evaluations(
            evaluations, MAX_RATING_DETAIL_EVALS
        )
    ]
    return payload


async def _tool_search_reviews(ctx: ToolContext, args: dict) -> dict:
    data = await _current_ratings_data()
    if data is None:
        return _ratings_unavailable()
    keyword = str(args.get("keyword") or "").strip()
    if not keyword:
        return {"error": "keyword 不能为空"}
    teacher_name = str(args.get("teacher") or "").strip()
    course_name = str(args.get("course") or "").strip()
    limit = _clamp_int(
        args.get("limit"), default=20, minimum=1, maximum=MAX_RATING_RESULTS
    )

    needle = keyword.casefold()
    teacher_profile = (
        _find_teacher_profile(data, teacher_name) if teacher_name else None
    )
    teacher_key = (
        str(teacher_profile.get("key") or "") if teacher_profile else ""
    )
    course_profile = (
        _find_course_profile(data, course_name, teacher_name)
        if course_name
        else None
    )
    course_key = str(course_profile.get("key") or "") if course_profile else ""

    matched: List[dict] = []
    for evaluation in data.evals_by_id.values():
        description = str(evaluation.get("description") or "")
        if needle not in description.casefold():
            continue
        teacher_keys = evaluation.get("teacher_keys") or []
        if teacher_key:
            if teacher_key not in teacher_keys:
                continue
        elif teacher_name:
            if not any(
                teacher_name in str(key) for key in teacher_keys
                if isinstance(key, str)
            ):
                continue
        if course_key:
            evaluation_course = str(
                evaluation.get("course_name_norm")
                or evaluation.get("course_name")
                or ""
            )
            if (
                course_key not in evaluation_course
                and evaluation_course not in course_key
            ):
                continue
        elif course_name:
            evaluation_course = str(
                evaluation.get("course_name_norm")
                or evaluation.get("course_name")
                or ""
            ).casefold()
            if course_name.casefold() not in evaluation_course:
                continue
        matched.append(evaluation)

    recent = _rating_recent_evaluations(matched, limit)
    return {
        "count": len(matched),
        "reviews": [
            _rating_evaluation_brief(evaluation, data) for evaluation in recent
        ],
        "truncated": len(matched) > limit,
    }


async def _tool_plan_list(ctx: ToolContext, args: dict) -> dict:
    plans = await plans_tools.list_plans(ctx.client_id)
    return {
        "plans": [plan.model_dump(mode="json") for plan in plans],
        "active_plan_id": ctx.conversation.active_plan_id,
    }


async def _tool_plan_create(ctx: ToolContext, args: dict) -> dict:
    name = str(args.get("name", "")).strip()
    if not name:
        return {"error": "计划名称不能为空"}
    plan = await plans_tools.create_plan(
        ctx.client_id, name, source="ai", label="AI 新建计划"
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_duplicate(ctx: ToolContext, args: dict) -> dict:
    plan = await plans_tools.duplicate_plan(
        ctx.client_id,
        str(args.get("plan_id", "")),
        source="ai",
        label="AI 复制计划",
    )
    if plan is None:
        return {"error": "计划不存在"}
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_rename(ctx: ToolContext, args: dict) -> dict:
    name = str(args.get("name", "")).strip()
    if not name:
        return {"error": "计划名称不能为空"}
    plan = await store.rename_plan(
        ctx.client_id,
        str(args.get("plan_id", "")),
        name,
        source="ai",
        label="AI 重命名计划",
    )
    _activate(ctx, plan)
    return _plan_brief(plan)


async def _tool_plan_delete(ctx: ToolContext, args: dict) -> dict:
    plan_id = str(args.get("plan_id", ""))
    deleted = await store.delete_plan(ctx.client_id, plan_id)
    if deleted and ctx.conversation.active_plan_id == plan_id:
        ctx.conversation.active_plan_id = None
    return {"deleted": deleted, "plan_id": plan_id}


async def _tool_plan_add_items(ctx: ToolContext, args: dict) -> dict:
    client = await ctx.jw_client()
    if client is None:
        return _login_hint()
    raw_items = args.get("items") or []
    requests = [
        PlanItemAddRequest(
            course_code=str(item.get("course_code", "")),
            seq_code=str(item.get("seq_code", "")),
            force=bool(item.get("force", False)),
        )
        for item in raw_items
        if item.get("course_code")
    ]
    if not requests:
        return {"error": "items 不能为空"}
    plan = await plans_tools.add_items(
        ctx.client_id,
        str(args.get("plan_id", "")),
        requests,
        replace=bool(args.get("replace", False)),
        client=client,
        source="ai",
        label="AI 批量加课",
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_remove_items(ctx: ToolContext, args: dict) -> dict:
    raw_items = args.get("items") or []
    identifiers = [
        (str(item.get("course_code", "")), str(item.get("seq_code", "")))
        for item in raw_items
        if item.get("course_code")
    ]
    if not identifiers:
        return {"error": "items 不能为空"}
    plan = await plans_tools.remove_items(
        ctx.client_id,
        str(args.get("plan_id", "")),
        identifiers,
        source="ai",
        label="AI 批量删课",
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_replace_item(ctx: ToolContext, args: dict) -> dict:
    client = await ctx.jw_client()
    if client is None:
        return _login_hint()
    request = PlanItemReplaceRequest(
        old_course_code=str(args.get("old_course_code", "")),
        old_seq_code=str(args.get("old_seq_code", "")),
        new_course_code=str(args.get("new_course_code", "")),
        new_seq_code=str(args.get("new_seq_code", "")),
        force=bool(args.get("force", False)),
    )
    plan = await plans_tools.replace_item(
        ctx.client_id,
        str(args.get("plan_id", "")),
        request.old_course_code,
        request.old_seq_code,
        request,
        client=client,
        source="ai",
        label="AI 替换课程",
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_patch_item(ctx: ToolContext, args: dict) -> dict:
    plan = await plans_tools.patch_item(
        ctx.client_id,
        str(args.get("plan_id", "")),
        str(args.get("course_code", "")),
        str(args.get("seq_code", "")),
        locked=args.get("locked"),
        required=args.get("required"),
        forced=args.get("forced"),
        source="ai",
        label="AI 更新课程标记",
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_get(ctx: ToolContext, args: dict) -> dict:
    plan = await plans_tools.get_plan(
        ctx.client_id, str(args.get("plan_id", ""))
    )
    if plan is None:
        return {"error": "计划不存在"}
    _activate(ctx, plan)
    return _plan_detail(plan)


async def _tool_plan_analyze(ctx: ToolContext, args: dict) -> dict:
    iterations = args.get("iterations")
    if not isinstance(iterations, int) or iterations <= 0:
        iterations = settings.plan_analysis_iterations
    iterations = max(1, min(iterations, 10000))
    analysis = await plans_tools.analyze_plan(
        ctx.client_id, str(args.get("plan_id", "")), iterations
    )
    _activate(ctx, await plans_tools.get_plan(ctx.client_id, str(args.get("plan_id", ""))))
    return analysis.model_dump(mode="json")


async def _tool_plan_metrics(ctx: ToolContext, args: dict) -> dict:
    week = args.get("week")
    metrics = await plans_tools.plan_metrics(
        ctx.client_id,
        str(args.get("plan_id", "")),
        week=week if isinstance(week, int) else None,
    )
    _activate(ctx, await plans_tools.get_plan(ctx.client_id, str(args.get("plan_id", ""))))
    return metrics.model_dump(mode="json")


async def _tool_plan_optimize(ctx: ToolContext, args: dict) -> dict:
    client = await ctx.jw_client()
    if client is None:
        return _login_hint()
    raw_constraints = args.get("constraints") or {}
    allowed = set(OptimizeConstraints.model_fields)
    request = OptimizeRequest(
        candidate_limit=int(args.get("candidate_limit") or 60),
        constraints=OptimizeConstraints(
            **{
                key: value
                for key, value in raw_constraints.items()
                if key in allowed
            }
        ),
        apply=bool(args.get("apply", False)),
    )
    result = await plans_tools.optimize_plan(
        ctx.client_id,
        str(args.get("plan_id", "")),
        request,
        client=client,
        source="ai",
        label="AI 优化写回计划",
    )
    if result.applied:
        _activate(
            ctx,
            await plans_tools.get_plan(
                ctx.client_id, str(args.get("plan_id", ""))
            ),
        )
    return result.model_dump(mode="json")


async def _tool_plan_list_versions(ctx: ToolContext, args: dict) -> dict:
    versions = await plans_tools.list_versions(
        ctx.client_id, str(args.get("plan_id", ""))
    )
    return {
        "versions": [
            version.model_dump(mode="json") for version in versions
        ]
    }


async def _tool_plan_restore_version(ctx: ToolContext, args: dict) -> dict:
    plan = await plans_tools.restore_version(
        ctx.client_id,
        str(args.get("plan_id", "")),
        str(args.get("version_id", "")),
        source="ai",
        label="AI 回滚版本",
    )
    _activate(ctx, plan)
    return _plan_detail(plan)


_HANDLERS: Dict[str, Callable[[ToolContext, dict], Awaitable[dict]]] = {
    "search_courses": _tool_search_courses,
    "get_course_detail": _tool_get_course_detail,
    "search_teacher_ratings": _tool_search_teacher_ratings,
    "get_teacher_rating": _tool_get_teacher_rating,
    "get_course_ratings": _tool_get_course_ratings,
    "search_reviews": _tool_search_reviews,
    "plan_list": _tool_plan_list,
    "plan_create": _tool_plan_create,
    "plan_duplicate": _tool_plan_duplicate,
    "plan_rename": _tool_plan_rename,
    "plan_delete": _tool_plan_delete,
    "plan_add_items": _tool_plan_add_items,
    "plan_remove_items": _tool_plan_remove_items,
    "plan_replace_item": _tool_plan_replace_item,
    "plan_patch_item": _tool_plan_patch_item,
    "plan_get": _tool_plan_get,
    "plan_analyze": _tool_plan_analyze,
    "plan_metrics": _tool_plan_metrics,
    "plan_optimize": _tool_plan_optimize,
    "plan_list_versions": _tool_plan_list_versions,
    "plan_restore_version": _tool_plan_restore_version,
}

# 注册表与实现必须一一对应（ask_user 由循环特殊处理，无 handler）。
if set(_HANDLERS) | {"ask_user"} != set(TOOL_NAMES):
    raise RuntimeError("AI 工具注册表与实现不一致")


async def _execute_tool(ctx: ToolContext, name: str, args: dict) -> dict:
    handler = _HANDLERS.get(name)
    if handler is None:
        return {"error": f"未知工具：{name}"}
    try:
        return await handler(ctx, args)
    except store.PlanNotFoundError:
        return {"error": "计划不存在"}
    except store.ItemNotFoundError as exc:
        return {"error": str(exc) or "课程项不存在"}
    except store.DuplicateItemError as exc:
        return {"error": f"课程已存在：{exc}"}
    except store.VersionNotFoundError:
        return {"error": "版本不存在"}
    except plans_tools.IneligibleItemError as exc:
        return {"error": str(exc), "reasons": exc.reasons}
    except plans_tools.LoginRequiredError as exc:
        return {"error": str(exc)}
    except plans_tools.CourseResolutionError as exc:
        return {"error": f"无法解析课程：{exc}"}
    except AgentError as exc:
        return {"error": exc.message}
    except Exception as exc:  # pragma: no cover - 防御性兜底
        logger.warning("AI tool %s failed: %s", name, exc)
        return {"error": f"工具执行失败：{name}"}


# ── 事件与消息辅助 ───────────────────────────────────────────


def _event(name: str, data: Optional[dict] = None) -> dict:
    return {"event": name, "data": data or {}}


def _parse_arguments(raw: Any) -> dict:
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _clip_for_event(result: Any) -> Any:
    try:
        text = json.dumps(result, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return {"error": "工具结果无法序列化"}
    if len(text) <= MAX_EVENT_RESULT_CHARS:
        return result
    return {"truncated": True, "content": text[:MAX_EVENT_RESULT_CHARS]}


def _serialize_tool_result(result: Any) -> str:
    try:
        text = json.dumps(result, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        text = json.dumps({"error": "工具结果无法序列化"}, ensure_ascii=False)
    if len(text) > MAX_TOOL_RESULT_CHARS:
        return json.dumps(
            {"truncated": True, "content": text[:MAX_TOOL_RESULT_CHARS]},
            ensure_ascii=False,
        )
    return text


def _finish_turn(conversation: Conversation) -> None:
    """结束一轮对话：完整保留历史，只更新时间戳。"""
    conversation.updated_at = time.time()


async def _resolve_system_prompt(client_id: str) -> str:
    """读取当前 client 的计划设置并构造系统提示词。

    设置读取失败时回退到配置中的原提示词，不阻塞对话。
    """
    try:
        plan_settings = await store.get_settings(client_id)
        return build_system_prompt(
            plan_settings, base_prompt=settings.ai_system_prompt
        )
    except Exception as exc:  # pragma: no cover - 存储异常兜底
        logger.warning("Failed to load plan settings for AI prompt: %s", exc)
        return settings.ai_system_prompt


def _build_payload(provider: ActiveProvider, conversation: Conversation) -> dict:
    messages: List[dict] = [
        {
            "role": "system",
            "content": conversation.system_prompt or settings.ai_system_prompt,
        }
    ]
    messages.extend(list(conversation.messages))
    return {
        "model": provider.model,
        "messages": messages,
        "tools": tool_schemas(),
        "tool_choice": "auto",
        "stream": True,
        "temperature": 0.2,
    }


def _accumulate_tool_call(acc: Dict[int, dict], chunk: dict) -> None:
    index = int(chunk.get("index", 0))
    entry = acc.setdefault(
        index, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}}
    )
    if chunk.get("id"):
        entry["id"] = chunk["id"]
    function = chunk.get("function") or {}
    if function.get("name"):
        entry["function"]["name"] = function["name"]
    if function.get("arguments"):
        entry["function"]["arguments"] += function["arguments"]


def _finalize_tool_calls(acc: Dict[int, dict]) -> List[dict]:
    calls: List[dict] = []
    for index in sorted(acc):
        entry = acc[index]
        if not entry["function"]["name"]:
            continue
        if not entry["id"]:
            entry["id"] = f"call_{index}_{uuid.uuid4().hex[:8]}"
        calls.append(entry)
    return calls


# ── 上游流式调用 ─────────────────────────────────────────────


def _classify_http_error(status: int, body: str) -> str:
    text = (body or "").lower()
    if status == 401:
        return "上游认证失败，请检查 API Key"
    if status == 403:
        return "上游拒绝访问，请检查账号权限"
    if status == 404:
        return "上游接口不存在，请检查 base_url"
    if status == 429:
        return "上游限流，请稍后重试"
    if status in (400, 404, 422) and (
        "tool" in text or "function" in text or "tools" in text
    ):
        return "上游不支持原生 tools（本工具不做 JSON 降级），请更换支持 tool calling 的模型"
    if status in (400, 422):
        return "上游拒绝了请求，请检查模型是否支持原生 tools 与流式调用"
    return f"上游返回 HTTP {status}，请稍后重试"


def _normalize_stream_chunk(chunk: Any) -> List[dict]:
    if not isinstance(chunk, dict):
        return []
    choices = chunk.get("choices")
    if not isinstance(choices, list) or not choices:
        return []
    choice = choices[0]
    if not isinstance(choice, dict):
        return []
    events: List[dict] = []
    delta = choice.get("delta")
    if isinstance(delta, dict):
        content = delta.get("content")
        if isinstance(content, str) and content:
            events.append({"type": "content", "text": content})
        tool_calls = delta.get("tool_calls")
        if isinstance(tool_calls, list):
            for call in tool_calls:
                if not isinstance(call, dict):
                    continue
                function = call.get("function") or {}
                events.append(
                    {
                        "type": "tool_call_delta",
                        "index": int(call.get("index", 0)),
                        "id": call.get("id"),
                        "function": {
                            "name": function.get("name"),
                            "arguments": function.get("arguments"),
                        },
                    }
                )
    finish_reason = choice.get("finish_reason")
    if finish_reason:
        events.append({"type": "finish", "reason": finish_reason})
    return events


async def _read_error_body(response: Any) -> str:
    try:
        raw = await response.aread()
    except Exception:  # pragma: no cover - 防御性
        return ""
    if isinstance(raw, bytes):
        return raw.decode("utf-8", "ignore")[:2000]
    return str(raw)[:2000]


async def _stream_chat(
    provider: ActiveProvider, payload: dict
) -> AsyncIterator[dict]:
    """调用上游流式 chat/completions，按规范化 chunk 产出增量。"""
    url = f"{provider.base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {provider.api_key or ''}",
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
    }
    timeout = httpx.Timeout(REQUEST_TIMEOUT, connect=CONNECT_TIMEOUT)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST", url, json=payload, headers=headers
            ) as response:
                if response.status_code != 200:
                    body = await _read_error_body(response)
                    raise AgentUpstreamError(
                        _classify_http_error(response.status_code, body)
                    )
                async for line in response.aiter_lines():
                    line = (line or "").strip()
                    if not line or line.startswith(":"):
                        continue
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data:
                        continue
                    if data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError:
                        continue
                    for normalized in _normalize_stream_chunk(chunk):
                        yield normalized
    except httpx.TimeoutException as exc:
        raise AgentUpstreamError("上游响应超时，请稍后重试") from exc
    except httpx.HTTPError as exc:
        raise AgentUpstreamError("无法连接到 AI 上游，请检查网络与 base_url") from exc


# ── Agent 循环 ───────────────────────────────────────────────


async def _active_provider(client_id: str) -> ActiveProvider:
    try:
        provider = await providers.get_active_provider(client_id)
    except CryptoError as exc:
        logger.error("Failed to decrypt AI provider key: %s", exc)
        raise AgentError("AI 上游 API Key 解密失败，请重新保存 Key") from exc
    if provider is None:
        raise AgentError(
            "未配置可用的 AI 上游，请先在设置页添加并启用一个支持原生 tools 的模型"
        )
    if not provider.api_key:
        raise AgentError("当前 AI 上游未设置 API Key，请在设置页补充")
    return provider


def _make_pending(call: dict, args: dict, followups: List[dict]) -> PendingQuestion:
    options = args.get("options") or []
    if not isinstance(options, list):
        options = []
    cleaned_options = [
        {
            "id": str(option.get("id", "")),
            "label": str(option.get("label", "")),
            "description": str(option.get("description", "")),
        }
        for option in options
        if isinstance(option, dict)
    ]
    return PendingQuestion(
        tool_call_id=call["id"],
        question=str(args.get("question", "")).strip() or "请补充信息",
        options=cleaned_options,
        allow_multiple=bool(args.get("allow_multiple", False)),
        context=str(args.get("context", "")),
        followups=list(followups),
    )


async def _run_loop(
    ctx: ToolContext, provider: ActiveProvider
) -> AsyncIterator[dict]:
    conversation = ctx.conversation

    while True:
        payload = _build_payload(provider, conversation)
        text_parts: List[str] = []
        tool_acc: Dict[int, dict] = {}
        finish_reason: Optional[str] = None

        try:
            async for chunk in _stream_chat(provider, payload):
                kind = chunk.get("type")
                if kind == "content":
                    text_parts.append(chunk["text"])
                    yield _event("delta", {"content": chunk["text"]})
                elif kind == "tool_call_delta":
                    _accumulate_tool_call(tool_acc, chunk)
                elif kind == "finish":
                    finish_reason = chunk.get("reason")
        except AgentError as exc:
            yield _event("error", {"message": exc.message})
            return

        assistant_message: Dict[str, Any] = {
            "role": "assistant",
            "content": "".join(text_parts) or None,
        }
        calls = _finalize_tool_calls(tool_acc)
        if calls:
            assistant_message["tool_calls"] = calls
        conversation.messages.append(assistant_message)

        if not calls:
            _finish_turn(conversation)
            yield _event("done", {"finish_reason": finish_reason or "stop"})
            return

        for position, call in enumerate(calls):
            name = call["function"]["name"]
            args = _parse_arguments(call["function"].get("arguments"))
            yield _event(
                "tool_call", {"id": call["id"], "name": name, "arguments": args}
            )

            if name == "ask_user":
                pending = _make_pending(call, args, calls[position + 1:])
                conversation.pending = pending
                conversation.updated_at = time.time()
                yield _event(
                    "ask_user",
                    {
                        "tool_call_id": pending.tool_call_id,
                        "question": pending.question,
                        "options": pending.options,
                        "allow_multiple": pending.allow_multiple,
                        "context": pending.context,
                    },
                )
                return

            result = await _execute_tool(ctx, name, args)
            conversation.messages.append(
                {
                    "role": "tool",
                    "tool_call_id": call["id"],
                    "content": _serialize_tool_result(result),
                }
            )
            conversation.recent_tool_results = (
                conversation.recent_tool_results
                + [{"name": name, "result": _clip_for_event(result)}]
            )[-MAX_RECENT_TOOL_RESULTS:]
            yield _event(
                "tool_result",
                {"id": call["id"], "name": name, "result": _clip_for_event(result)},
            )


async def _run_followups(
    ctx: ToolContext, followups: List[dict]
) -> AsyncIterator[dict]:
    """回答 ask_user 后，执行同批 assistant 消息里尚未执行的 tool_calls。"""
    for position, call in enumerate(followups):
        name = call["function"]["name"]
        args = _parse_arguments(call["function"].get("arguments"))
        yield _event("tool_call", {"id": call["id"], "name": name, "arguments": args})
        if name == "ask_user":
            nested = _make_pending(call, args, followups[position + 1:])
            ctx.conversation.pending = nested
            yield _event(
                "ask_user",
                {
                    "tool_call_id": nested.tool_call_id,
                    "question": nested.question,
                    "options": nested.options,
                    "allow_multiple": nested.allow_multiple,
                    "context": nested.context,
                },
            )
            return
        result = await _execute_tool(ctx, name, args)
        ctx.conversation.messages.append(
            {
                "role": "tool",
                "tool_call_id": call["id"],
                "content": _serialize_tool_result(result),
            }
        )
        yield _event(
            "tool_result",
            {"id": call["id"], "name": name, "result": _clip_for_event(result)},
        )


async def start_chat(
    client_id: str,
    conversation_id: str,
    message: str,
    *,
    jw_client_getter: Optional[
        Callable[[], Awaitable[Optional[httpx.AsyncClient]]]
    ] = None,
) -> AsyncIterator[dict]:
    """处理一条用户消息并产出流式事件。"""
    conversation = _SESSIONS.get(_key(client_id, conversation_id))
    if conversation is None:
        conversation = Conversation(
            client_id=client_id, conversation_id=conversation_id
        )
        _SESSIONS[_key(client_id, conversation_id)] = conversation

    if conversation.pending is not None:
        yield _event(
            "error",
            {"message": "当前会话有待回答的问题，请先回答或选择「聊聊这一点」"},
        )
        return

    text = (message or "").strip()
    if not text:
        yield _event("error", {"message": "消息不能为空"})
        return

    conversation.messages.append({"role": "user", "content": text})
    conversation.updated_at = time.time()

    # 会话开始时按 client_id 读取计划设置并注入基本要求；失败时回退原提示词。
    conversation.system_prompt = await _resolve_system_prompt(client_id)

    try:
        provider = await _active_provider(client_id)
    except AgentError as exc:
        yield _event("error", {"message": exc.message})
        return

    ctx = ToolContext(
        client_id=client_id,
        conversation=conversation,
        jw_client_getter=jw_client_getter,
    )
    yield _event(
        "start",
        {
            "conversation_id": conversation_id,
            "provider": provider.name,
            "model": provider.model,
            "active_plan_id": conversation.active_plan_id,
        },
    )
    async for event in _run_loop(ctx, provider):
        yield event


async def resume_chat(
    client_id: str,
    conversation_id: str,
    pending: PendingQuestion,
    answer: AskUserAnswer,
    *,
    jw_client_getter: Optional[
        Callable[[], Awaitable[Optional[httpx.AsyncClient]]]
    ] = None,
) -> AsyncIterator[dict]:
    """用 ask_user 的回答恢复循环。``pending`` 由 ``prepare_answer`` 原子取得。"""
    conversation = _SESSIONS.get(_key(client_id, conversation_id))
    if conversation is None:
        yield _event("error", {"message": "会话不存在或已重置"})
        return

    try:
        provider = await _active_provider(client_id)
    except AgentError as exc:
        yield _event("error", {"message": exc.message})
        return

    ctx = ToolContext(
        client_id=client_id,
        conversation=conversation,
        jw_client_getter=jw_client_getter,
    )

    yield _event(
        "start",
        {
            "conversation_id": conversation_id,
            "provider": provider.name,
            "model": provider.model,
            "resumed": True,
            "active_plan_id": conversation.active_plan_id,
        },
    )

    text = (answer.text or "").strip()
    # 回答作为 tool 结果写回，保持 OpenAI assistant(tool_calls) → tool 的消息配对。
    answer_payload = {
        "option_ids": list(answer.option_ids),
        "text": text,
        "discuss": bool(answer.discuss),
    }
    conversation.messages.append(
        {
            "role": "tool",
            "tool_call_id": pending.tool_call_id,
            "content": _serialize_tool_result(answer_payload),
        }
    )
    yield _event(
        "tool_result",
        {
            "id": pending.tool_call_id,
            "name": "ask_user",
            "result": answer_payload,
        },
    )

    # 先补齐同批 assistant 消息的其余 tool 结果，再插入讨论消息，
    # 保证 assistant(tool_calls) → tool 的消息配对不被 user 消息打断。
    async for event in _run_followups(ctx, pending.followups):
        yield event
    if conversation.pending is not None:
        return

    if answer.discuss:
        # 关闭问题并转为普通用户消息，继续讨论。
        discussion = text or "我们聊聊这个问题"
        conversation.messages.append(
            {
                "role": "user",
                "content": f"关于问题「{pending.question}」：{discussion}",
            }
        )

    async for event in _run_loop(ctx, provider):
        yield event
