"""AI Agent 循环测试（T6）。

覆盖：普通回复、多工具调用、无轮次上限、ask_user 暂停/回答/聊聊、无上游、
上游不支持 tools、工具注册表白名单、optimize apply 接线，以及 SSE 端点状态码。

所有上游均为脚本化假流；测试不联网、不使用真实 API Key。
"""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from ai import agent, providers
from config import settings
from models.schemas import (
    CourseInfo,
    OptimizeRequest,
    PlanSettings,
    TimeSlot,
)
from plans import tools as plans_tools
from plans import store
from routers import ai as ai_router

HEADERS = {"X-Client-Id": "client-ai-agent-0001"}
FAKE_KEY = "unit-test-agent-key-xyz789"
CID = "client-ai-agent-0001"


# ── 假流 ─────────────────────────────────────────────────────


class ScriptedStream:
    """按轮次返回预设 chunk 的假 ``_stream_chat``；同一轮内分片累积。"""

    def __init__(self, rounds):
        self.rounds = rounds
        self.calls = 0

    def __call__(self, provider, payload):
        index = min(self.calls, len(self.rounds) - 1)
        self.calls += 1
        chunks = self.rounds[index]

        async def generator():
            for chunk in chunks:
                yield chunk

        return generator()


class RaisingStream:
    def __init__(self, error):
        self.error = error

    def __call__(self, provider, payload):
        async def generator():
            raise self.error
            yield  # pragma: no cover - 保持生成器语义

        return generator()


def _text_round(text="好的"):
    return [
        {"type": "content", "text": text},
        {"type": "finish", "reason": "stop"},
    ]


def _tool_round(*calls):
    """构造一轮 tool_call chunk；每个 call 为 (id, name, arguments 分片列表)。"""
    chunks = []
    for index, (call_id, name, arguments) in enumerate(calls):
        for position, fragment in enumerate(arguments):
            chunks.append(
                {
                    "type": "tool_call_delta",
                    "index": index,
                    "id": call_id if position == 0 else None,
                    "function": {
                        "name": name if position == 0 else None,
                        "arguments": fragment,
                    },
                }
            )
    chunks.append({"type": "finish", "reason": "tool_calls"})
    return chunks


def _ask_round(question="你更想晚上没课还是少早八？"):
    args = json.dumps(
        {
            "question": question,
            "options": [
                {"id": "evening", "label": "晚上没课"},
                {"id": "morning", "label": "少早八"},
            ],
            "allow_multiple": False,
        },
        ensure_ascii=False,
    )
    return _tool_round(("call_ask_1", "ask_user", [args]))


async def _collect(events):
    return [event async for event in events]


def _names(events):
    return [event["event"] for event in events]


# ── 评价库假数据 ─────────────────────────────────────────────


RATING_TEACHER = {
    "key": "吴永超|马克思主义学院",
    "name": "吴永超",
    "college": "马克思主义学院",
    "same_name_group": "吴永超",
    "aliases": ["吴永超"],
    "course_ids": ["course-1"],
    "courses": [
        {
            "id": "course-1",
            "name": "习近平新时代中国特色社会主义思想概论",
            "campus": "江安",
            "category": 33,
            "rate": 4.0,
        }
    ],
    "stats": {
        "course_count": 1,
        "evaluation_count": 2,
        "avg_rate": 4.5,
        "rate_dist": {"4.0": 1, "5.0": 1},
        "check_dist": {"10": 1, "80": 1},
        "score_dist": {"40": 1, "50": 1},
        "exam_dist": {"20": 2},
    },
    "evaluation_ids": ["eval-2", "eval-1"],
}

RATING_COURSE = {
    "key": "习近平新时代中国特色社会主义思想概论",
    "display_name": "习近平新时代中国特色社会主义思想概论",
    "base_name": "习近平新时代中国特色社会主义思想概论",
    "course_ids": ["course-1"],
    "course_count": 1,
    "teachers": [
        {
            "key": "吴永超|马克思主义学院",
            "name": "吴永超",
            "college": "马克思主义学院",
        }
    ],
    "campuses": ["江安"],
    "categories": [33],
    "stats": {
        "course_count": 1,
        "evaluation_count": 2,
        "avg_rate": 4.5,
        "rate_dist": {"4.0": 1, "5.0": 1},
        "check_dist": {"10": 1, "80": 1},
        "score_dist": {"40": 1, "50": 1},
        "exam_dist": {"20": 2},
    },
    "evaluation_ids": ["eval-2", "eval-1"],
}

RATING_EVALUATIONS = {
    "eval-1": {
        "id": "eval-1",
        "course_id": "course-1",
        "course_name": "习近平新时代中国特色社会主义思想概论",
        "course_name_norm": "习近平新时代中国特色社会主义思想概论",
        "teacher_keys": ["吴永超|马克思主义学院"],
        "rate": 4.0,
        "check_probability": 10,
        "score": 40,
        "exam_method": 20,
        "description": "课程内容充实，作业适中。",
        "created_at": "2025-01-02T00:00:00+08:00",
    },
    "eval-2": {
        "id": "eval-2",
        "course_id": "course-1",
        "course_name": "习近平新时代中国特色社会主义思想概论",
        "course_name_norm": "习近平新时代中国特色社会主义思想概论",
        "teacher_keys": ["吴永超|马克思主义学院"],
        "rate": 5.0,
        "check_probability": 80,
        "score": 50,
        "exam_method": 20,
        "description": "老师人很好，上课回答问题可以加分。",
        "created_at": "2026-01-02T00:00:00+08:00",
    },
}


def _make_rating_data():
    teacher = RATING_TEACHER
    course = RATING_COURSE
    evaluations = RATING_EVALUATIONS
    return SimpleNamespace(
        teachers=[teacher],
        courses=[course],
        teachers_by_key={teacher["key"]: teacher},
        teachers_by_name={teacher["name"]: [teacher]},
        courses_by_key={course["key"]: course},
        evals_by_id=dict(evaluations),
        evals_by_teacher_key={teacher["key"]: list(evaluations.values())},
        evals_by_course_key={course["key"]: list(evaluations.values())},
    )


class _FakeRatingsStore:
    def __init__(self, data):
        self._data = data

    def get_data(self):
        return self._data


# ── 基础夹具 ─────────────────────────────────────────────────


class AgentBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        self.ai_root = root / "ai"
        self.ai_root.mkdir(parents=True, exist_ok=True)
        self.plan_root = root / "plans"
        self.plan_root.mkdir(parents=True, exist_ok=True)

        self._orig = {
            "ai_config_dir": settings.ai_config_dir,
            "ai_master_key_path": settings.ai_master_key_path,
            "ai_providers_file": settings.ai_providers_file,
            "plan_store_dir": settings.plan_store_dir,
        }
        settings.ai_config_dir = str(self.ai_root)
        settings.ai_master_key_path = str(self.ai_root / "ai_master.key")
        settings.ai_providers_file = str(self.ai_root / "ai_providers.json")
        settings.plan_store_dir = str(self.plan_root)
        self.addCleanup(self._restore)

        agent._SESSIONS.clear()
        self.addCleanup(agent._SESSIONS.clear)

        await self._create_active_provider()

    def _restore(self):
        for name, value in self._orig.items():
            setattr(settings, name, value)

    async def _create_active_provider(self, client_id=CID):
        provider = await providers.create_provider(
            client_id,
            providers.AiProviderCreate(
                name="测试上游",
                base_url="https://api.example.com/v1",
                model="model-test",
                api_key=FAKE_KEY,
            ),
        )
        await providers.activate_provider(client_id, provider.id)
        return provider


class TestAgentLoop(AgentBase):
    async def test_plain_reply_streams_delta_and_done(self):
        stream = ScriptedStream([_text_round("你好，我可以帮你规划模拟课表")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            events = await _collect(
                agent.start_chat(CID, "conv-plain", "你好")
            )

        self.assertEqual(_names(events), ["start", "delta", "done"])
        self.assertEqual(events[1]["data"]["content"], "你好，我可以帮你规划模拟课表")
        conversation = agent.get_conversation(CID, "conv-plain")
        self.assertIsNotNone(conversation)
        self.assertEqual(conversation.messages[0], {"role": "user", "content": "你好"})
        self.assertEqual(conversation.messages[-1]["role"], "assistant")

    async def test_basic_requirements_are_injected_into_system_prompt(self):
        await store.save_settings(
            CID,
            PlanSettings(
                my_major="计算机科学与技术",
                campus="江安校区",
                expected_credits=20,
                required_courses=["英语"],
                preferred_tags=["给分高"],
                avoid_tags=["早八"],
                extra_notes="希望不要太满。",
            ),
        )
        captured = {}

        def capture_stream(provider, payload):
            captured["payload"] = payload

            async def generator():
                yield {"type": "content", "text": "好的"}
                yield {"type": "finish", "reason": "stop"}

            return generator()

        with mock.patch("ai.agent._stream_chat", new=capture_stream):
            await _collect(agent.start_chat(CID, "conv-requirements", "你好"))

        system = captured["payload"]["messages"][0]
        self.assertEqual(system["role"], "system")
        for expected in (
            "计算机科学与技术",
            "江安校区",
            "英语",
            "给分高",
            "早八",
            "希望不要太满。",
            "候选课表",
            "只有「可选目录课余量不足」与「计划内时间冲突」是硬事实",
            "force",
        ):
            self.assertIn(expected, system["content"])

    async def test_settings_read_failure_falls_back_to_default_prompt(self):
        captured = {}

        def capture_stream(provider, payload):
            captured["payload"] = payload

            async def generator():
                yield {"type": "content", "text": "好的"}
                yield {"type": "finish", "reason": "stop"}

            return generator()

        with mock.patch(
            "ai.agent.store.get_settings",
            new=mock.AsyncMock(side_effect=RuntimeError("boom")),
        ):
            with mock.patch("ai.agent._stream_chat", new=capture_stream):
                events = await _collect(
                    agent.start_chat(CID, "conv-fallback", "你好")
                )

        self.assertEqual(_names(events)[-1], "done")
        conversation = agent.get_conversation(CID, "conv-fallback")
        self.assertEqual(conversation.system_prompt, settings.ai_system_prompt)
        self.assertNotIn("USER_PREFERENCES", conversation.system_prompt)
        self.assertEqual(
            captured["payload"]["messages"][0]["content"],
            settings.ai_system_prompt,
        )

    async def test_multiple_tool_calls_and_accumulated_arguments(self):
        # 第一轮同时调用 plan_list 与 plan_create；plan_create 参数分两片到达。
        round_one = _tool_round(
            ("call_list", "plan_list", ["{}"]),
            ("call_create", "plan_create", ['{"na', 'me": "AI 计划"}']),
        )
        stream = ScriptedStream([round_one, _text_round("已创建计划")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            events = await _collect(
                agent.start_chat(CID, "conv-tools", "新建一个计划")
            )

        names = _names(events)
        self.assertEqual(names.count("tool_call"), 2)
        self.assertEqual(names.count("tool_result"), 2)
        self.assertEqual(names[-1], "done")
        tool_calls = [e for e in events if e["event"] == "tool_call"]
        self.assertEqual(
            [e["data"]["name"] for e in tool_calls],
            ["plan_list", "plan_create"],
        )
        self.assertEqual(tool_calls[1]["data"]["arguments"], {"name": "AI 计划"})

        plans = await plans_tools.list_plans(CID)
        self.assertEqual([plan.name for plan in plans], ["AI 计划"])
        conversation = agent.get_conversation(CID, "conv-tools")
        self.assertEqual(conversation.active_plan_id, plans[0].id)

    async def test_tool_rounds_are_not_capped(self):
        # 超过旧配置上限（12 轮）仍应继续执行并正常结束。
        rounds = [_tool_round(("call_list", "plan_list", ["{}"]))] * 13
        stream = ScriptedStream(rounds + [_text_round("完成")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            events = await _collect(
                agent.start_chat(CID, "conv-rounds", "一直调用工具")
            )

        self.assertEqual(_names(events)[-1], "done")
        self.assertEqual(_names(events).count("tool_call"), 13)
        self.assertEqual(stream.calls, 14)

    async def test_ask_user_pauses_then_answer_resumes(self):
        stream = ScriptedStream([_ask_round("选择偏好？"), _text_round("明白")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            first = await _collect(
                agent.start_chat(CID, "conv-ask", "帮我选课")
            )
        self.assertIn("ask_user", _names(first))
        self.assertNotIn("done", _names(first))
        conversation = agent.get_conversation(CID, "conv-ask")
        self.assertIsNotNone(conversation.pending)
        self.assertEqual(conversation.pending.question, "选择偏好？")

        conversation, pending = await agent.prepare_answer(CID, "conv-ask")
        self.assertIsNone(conversation.pending)

        with mock.patch("ai.agent._stream_chat", new=stream):
            resumed = await _collect(
                agent.resume_chat(
                    CID,
                    "conv-ask",
                    pending,
                    agent.AskUserAnswer(option_ids=["evening"]),
                )
            )
        self.assertTrue(resumed[0]["data"]["resumed"])
        self.assertEqual(_names(resumed)[-1], "done")
        tool_messages = [
            message
            for message in conversation.messages
            if message.get("role") == "tool"
        ]
        self.assertTrue(
            any(message["tool_call_id"] == "call_ask_1" for message in tool_messages)
        )

    async def test_duplicate_answer_conflicts(self):
        stream = ScriptedStream([_ask_round(), _text_round()])
        with mock.patch("ai.agent._stream_chat", new=stream):
            await _collect(agent.start_chat(CID, "conv-dup", "开始"))
        await agent.prepare_answer(CID, "conv-dup")

        with self.assertRaises(agent.AgentConversationConflict):
            await agent.prepare_answer(CID, "conv-dup")

    async def test_concurrent_answer_only_one_wins(self):
        stream = ScriptedStream([_ask_round(), _text_round()])
        with mock.patch("ai.agent._stream_chat", new=stream):
            await _collect(agent.start_chat(CID, "conv-race", "开始"))

        results = await asyncio.gather(
            agent.prepare_answer(CID, "conv-race"),
            agent.prepare_answer(CID, "conv-race"),
            return_exceptions=True,
        )
        conflicts = [
            item
            for item in results
            if isinstance(item, agent.AgentConversationConflict)
        ]
        successes = [item for item in results if not isinstance(item, Exception)]
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(len(successes), 1)

    async def test_discuss_closes_question_and_continues(self):
        stream = ScriptedStream([_ask_round("是否接受早八？"), _text_round("我们继续讨论")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            await _collect(agent.start_chat(CID, "conv-discuss", "帮我"))
        conversation, pending = await agent.prepare_answer(CID, "conv-discuss")

        with mock.patch("ai.agent._stream_chat", new=stream):
            events = await _collect(
                agent.resume_chat(
                    CID,
                    "conv-discuss",
                    pending,
                    agent.AskUserAnswer(text="早八太痛苦了", discuss=True),
                )
            )
        self.assertEqual(_names(events)[-1], "done")
        self.assertIsNone(conversation.pending)
        user_messages = [
            message for message in conversation.messages if message.get("role") == "user"
        ]
        self.assertTrue(
            any("关于问题「是否接受早八？」" in message["content"] for message in user_messages)
        )

    async def test_no_active_provider_is_readable_error(self):
        other = "client-ai-agent-noprovider"
        events = await _collect(agent.start_chat(other, "conv-none", "你好"))
        self.assertEqual(_names(events), ["error"])
        self.assertIn("未配置可用的 AI 上游", events[0]["data"]["message"])
        self.assertNotIn(FAKE_KEY, json.dumps(events, ensure_ascii=False))

    async def test_unsupported_tools_is_readable_error(self):
        stream = RaisingStream(
            agent.AgentUpstreamError(
                "上游不支持原生 tools（本工具不做 JSON 降级），请更换支持 tool calling 的模型"
            )
        )
        with mock.patch("ai.agent._stream_chat", new=stream):
            events = await _collect(
                agent.start_chat(CID, "conv-notools", "你好")
            )
        self.assertEqual(_names(events)[-1], "error")
        self.assertIn("不支持原生 tools", events[-1]["data"]["message"])
        self.assertNotIn(FAKE_KEY, json.dumps(events, ensure_ascii=False))

    async def test_history_is_preserved_without_truncation(self):
        conversation = agent.Conversation(client_id=CID, conversation_id="conv-trim")
        conversation.messages = [
            {"role": "user", "content": "u1"},
            {"role": "assistant", "content": "a1"},
            {"role": "user", "content": "u2"},
            {"role": "assistant", "content": "a2"},
            {"role": "user", "content": "u3"},
            {"role": "assistant", "content": "a3"},
        ]
        agent._SESSIONS[(CID, "conv-trim")] = conversation
        stream = ScriptedStream([_text_round("a4")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            await _collect(agent.start_chat(CID, "conv-trim", "u4"))
        self.assertEqual(conversation.messages[0]["content"], "u1")
        self.assertEqual(conversation.messages[5]["content"], "a3")
        self.assertEqual(conversation.messages[-1]["content"], "a4")
        self.assertEqual(len(conversation.messages), 8)

    async def test_optimize_apply_writes_versioned_plan(self):
        plan = await store.create_plan(CID, "优化目标")
        course = CourseInfo(
            course_code="MATH101",
            seq_code="01",
            name="高等数学",
            credit=3.0,
            week_desc="1-16周",
            remaining=10,
            time_slots=[TimeSlot(weekday=1, start_period=1, duration=2)],
        )

        async def fake_fetch(client, **kwargs):
            return [course]

        async def getter():
            return object()

        context = agent.ToolContext(
            client_id=CID,
            conversation=agent.Conversation(client_id=CID, conversation_id="conv-opt"),
            jw_client_getter=getter,
        )
        with mock.patch("plans.tools.fetch_available_courses", new=fake_fetch):
            result = await agent._execute_tool(
                context,
                "plan_optimize",
                {"plan_id": plan.id, "apply": True, "candidate_limit": 10},
            )

        self.assertNotIn("error", result)
        self.assertTrue(result["applied"])
        stored = await store.get_plan(CID, plan.id)
        self.assertEqual([item.course_code for item in stored.items], ["MATH101"])
        versions = await store.list_versions(CID, plan.id)
        self.assertEqual(versions[0].source, "ai")

    async def test_optimize_without_apply_does_not_write(self):
        plan = await store.create_plan(CID, "只读优化")
        course = CourseInfo(
            course_code="PHYS101",
            seq_code="01",
            name="大学物理",
            credit=3.0,
            week_desc="1-16周",
            remaining=5,
            time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)],
        )

        async def fake_fetch(client, **kwargs):
            return [course]

        async def getter():
            return object()

        context = agent.ToolContext(
            client_id=CID,
            conversation=agent.Conversation(client_id=CID, conversation_id="conv-ro"),
            jw_client_getter=getter,
        )
        with mock.patch("plans.tools.fetch_available_courses", new=fake_fetch):
            result = await agent._execute_tool(
                context, "plan_optimize", {"plan_id": plan.id, "apply": False}
            )
        self.assertFalse(result["applied"])
        stored = await store.get_plan(CID, plan.id)
        self.assertEqual(stored.items, [])

    async def test_search_courses_without_login_returns_tool_error(self):
        context = agent.ToolContext(
            client_id=CID,
            conversation=agent.Conversation(client_id=CID, conversation_id="conv-search"),
            jw_client_getter=None,
        )
        result = await agent._execute_tool(context, "search_courses", {"keyword": "数学"})
        self.assertIn("需要登录教务系统", result["error"])


class TestRatingTools(AgentBase):
    def _context(self):
        return agent.ToolContext(
            client_id=CID,
            conversation=agent.Conversation(
                client_id=CID, conversation_id="conv-ratings"
            ),
        )

    async def test_rating_tools_report_unavailable_without_exception(self):
        store = _FakeRatingsStore(None)
        calls = (
            ("search_teacher_ratings", {"keyword": "吴"}),
            ("get_teacher_rating", {"name": "吴永超"}),
            ("get_course_ratings", {"course_name": "军事理论"}),
            ("search_reviews", {"keyword": "给分"}),
        )
        context = self._context()
        with mock.patch("ai.agent.get_store", return_value=store):
            for name, args in calls:
                result = await agent._execute_tool(context, name, args)
                self.assertEqual(
                    result, {"error": "评价数据未导入或未启用"}, name
                )

    async def test_search_teacher_ratings_returns_distributions(self):
        store = _FakeRatingsStore(_make_rating_data())
        with mock.patch("ai.agent.get_store", return_value=store):
            result = await agent._execute_tool(
                self._context(), "search_teacher_ratings", {"keyword": "吴永超"}
            )
        self.assertEqual(result["count"], 1)
        teacher = result["teachers"][0]
        self.assertEqual(teacher["name"], "吴永超")
        self.assertEqual(teacher["avg_rate"], 4.5)
        self.assertEqual(teacher["check_dist"], {"10": 1, "80": 1})
        self.assertEqual(teacher["score_dist"], {"40": 1, "50": 1})
        self.assertEqual(teacher["exam_dist"], {"20": 2})

    async def test_get_teacher_rating_returns_recent_reviews(self):
        store = _FakeRatingsStore(_make_rating_data())
        with mock.patch("ai.agent.get_store", return_value=store):
            result = await agent._execute_tool(
                self._context(),
                "get_teacher_rating",
                {"name": "吴永超", "college": "马克思主义学院"},
            )
        self.assertEqual(result["name"], "吴永超")
        self.assertEqual(result["evaluation_total"], 2)
        self.assertEqual(len(result["recent_reviews"]), 2)
        # 按 created_at 倒序，最近评价在前。
        self.assertEqual(
            result["recent_reviews"][0]["description"],
            "老师人很好，上课回答问题可以加分。",
        )
        self.assertEqual(len(result["courses"]), 1)

    async def test_get_course_ratings_hides_attendance_distribution(self):
        store = _FakeRatingsStore(_make_rating_data())
        with mock.patch("ai.agent.get_store", return_value=store):
            result = await agent._execute_tool(
                self._context(),
                "get_course_ratings",
                {"course_name": "习近平新时代中国特色社会主义思想概论"},
            )
        self.assertEqual(result["display_name"], "习近平新时代中国特色社会主义思想概论")
        self.assertEqual(result["avg_rate"], 4.5)
        self.assertEqual(result["teacher_count"], 1)
        self.assertEqual(result["teachers"][0]["name"], "吴永超")
        self.assertNotIn("check_dist", result)
        self.assertEqual(len(result["recent_reviews"]), 2)

    async def test_search_reviews_matches_description_and_filters(self):
        store = _FakeRatingsStore(_make_rating_data())
        context = self._context()
        with mock.patch("ai.agent.get_store", return_value=store):
            all_hits = await agent._execute_tool(
                context, "search_reviews", {"keyword": "老师"}
            )
            teacher_hits = await agent._execute_tool(
                context,
                "search_reviews",
                {"keyword": "老师", "teacher": "吴永超"},
            )
            course_hits = await agent._execute_tool(
                context,
                "search_reviews",
                {
                    "keyword": "老师",
                    "course": "习近平新时代中国特色社会主义思想概论",
                },
            )
            miss = await agent._execute_tool(
                context, "search_reviews", {"keyword": "不存在的词"}
            )
        self.assertEqual(all_hits["count"], 1)
        self.assertEqual(all_hits["reviews"][0]["rate"], 5.0)
        self.assertEqual(teacher_hits["count"], 1)
        self.assertEqual(course_hits["count"], 1)
        self.assertEqual(miss["count"], 0)


class TestToolRegistry(unittest.TestCase):
    def test_registry_has_no_real_enrollment_capability(self):
        for name in agent.TOOL_NAMES:
            lowered = name.lower()
            self.assertNotIn("select", lowered, name)
            self.assertNotIn("grab", lowered, name)
        # 正向断言：必要工具存在。
        for required in (
            "search_courses",
            "get_course_detail",
            "search_teacher_ratings",
            "get_teacher_rating",
            "get_course_ratings",
            "search_reviews",
            "plan_list",
            "plan_create",
            "plan_add_items",
            "plan_get",
            "plan_metrics",
            "plan_optimize",
            "plan_list_versions",
            "plan_restore_version",
            "ask_user",
        ):
            self.assertIn(required, agent.TOOL_NAMES)

    def test_search_courses_description_points_to_rating_tools(self):
        spec = next(
            item
            for item in agent.TOOL_SPECS
            if item["function"]["name"] == "search_courses"
        )
        description = spec["function"]["description"]
        for name in (
            "search_teacher_ratings",
            "get_teacher_rating",
            "get_course_ratings",
            "search_reviews",
        ):
            self.assertIn(name, description)

    def test_tool_schemas_have_no_internal_handler(self):
        for schema in agent.tool_schemas():
            self.assertNotIn("_handler", schema)
            self.assertEqual(schema["type"], "function")

    def test_http_error_classification_is_safe(self):
        self.assertIn(
            "认证失败", agent._classify_http_error(401, '{"error":"bad key"}')
        )
        self.assertIn(
            "不支持原生 tools",
            agent._classify_http_error(400, "tools are not supported"),
        )
        self.assertIn("限流", agent._classify_http_error(429, ""))


# ── SSE 路由测试 ─────────────────────────────────────────────


class RouterBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        (root / "ai").mkdir(parents=True, exist_ok=True)
        (root / "plans").mkdir(parents=True, exist_ok=True)

        self._orig = {
            "ai_config_dir": settings.ai_config_dir,
            "ai_master_key_path": settings.ai_master_key_path,
            "ai_providers_file": settings.ai_providers_file,
            "plan_store_dir": settings.plan_store_dir,
        }
        settings.ai_config_dir = str(root / "ai")
        settings.ai_master_key_path = str(root / "ai" / "ai_master.key")
        settings.ai_providers_file = str(root / "ai" / "ai_providers.json")
        settings.plan_store_dir = str(root / "plans")
        self.addCleanup(self._restore)

        agent._SESSIONS.clear()
        self.addCleanup(agent._SESSIONS.clear)

        app = FastAPI()
        app.add_middleware(SessionMiddleware, secret_key="test-secret", max_age=None)
        app.include_router(ai_router.router, prefix="/api")
        self.client = TestClient(app)

        response = self.client.post(
            "/api/ai/providers",
            json={
                "name": "测试上游",
                "base_url": "https://api.example.com/v1",
                "model": "model-test",
                "api_key": FAKE_KEY,
            },
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 200, response.text)
        provider_id = response.json()["data"]["id"]
        response = self.client.post(
            f"/api/ai/providers/{provider_id}/activate", headers=HEADERS
        )
        self.assertEqual(response.status_code, 200, response.text)

    def _restore(self):
        for name, value in self._orig.items():
            setattr(settings, name, value)

    def _stream_text(self, path, body):
        with self.client.stream(
            "POST", path, json=body, headers=HEADERS
        ) as response:
            status = response.status_code
            text = "".join(response.iter_text())
        return status, text

    def test_chat_streams_sse_events(self):
        stream = ScriptedStream([_text_round("你好")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            status, text = self._stream_text(
                "/api/ai/chat", {"conversation_id": "conv-http", "message": "hi"}
            )
        self.assertEqual(status, 200)
        self.assertIn("event: start", text)
        self.assertIn("event: delta", text)
        self.assertIn("event: done", text)
        self.assertNotIn(FAKE_KEY, text)

    def test_answer_without_pending_is_409(self):
        response = self.client.post(
            "/api/ai/conversations/conv-missing/answer",
            json={"text": "x"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 404)

        # 会话存在但没有 pending → 409
        agent.prepare_chat(CID, "conv-idle")
        response = self.client.post(
            "/api/ai/conversations/conv-idle/answer",
            json={"text": "x"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 409)

    def test_chat_while_pending_is_409(self):
        stream = ScriptedStream([_ask_round(), _text_round()])
        with mock.patch("ai.agent._stream_chat", new=stream):
            status, text = self._stream_text(
                "/api/ai/chat", {"conversation_id": "conv-pending", "message": "hi"}
            )
        self.assertEqual(status, 200)
        self.assertIn("event: ask_user", text)

        response = self.client.post(
            "/api/ai/chat",
            json={"conversation_id": "conv-pending", "message": "再问"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 409)

    def test_answer_resumes_and_second_answer_is_409(self):
        stream = ScriptedStream([_ask_round(), _text_round("继续")])
        with mock.patch("ai.agent._stream_chat", new=stream):
            status, text = self._stream_text(
                "/api/ai/chat", {"conversation_id": "conv-answer", "message": "hi"}
            )
            self.assertEqual(status, 200)
            self.assertIn("event: ask_user", text)

            status, text = self._stream_text(
                "/api/ai/conversations/conv-answer/answer",
                {"option_ids": ["evening"]},
            )
            self.assertEqual(status, 200)
            self.assertIn("event: done", text)
            self.assertNotIn(FAKE_KEY, text)

        response = self.client.post(
            "/api/ai/conversations/conv-answer/answer",
            json={"text": "重复回答"},
            headers=HEADERS,
        )
        self.assertEqual(response.status_code, 409)

    def test_delete_resets_conversation(self):
        stream = ScriptedStream([_ask_round(), _text_round()])
        with mock.patch("ai.agent._stream_chat", new=stream):
            self._stream_text(
                "/api/ai/chat", {"conversation_id": "conv-reset", "message": "hi"}
            )
        self.assertIsNotNone(agent.get_conversation(CID, "conv-reset"))

        response = self.client.delete(
            "/api/ai/conversations/conv-reset", headers=HEADERS
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["data"]["deleted"])
        self.assertIsNone(agent.get_conversation(CID, "conv-reset"))


if __name__ == "__main__":
    unittest.main()
