"""工具服务层与新增端点测试：查询、预览、批量、指标与优化。"""

import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from models.schemas import (
    CourseInfo,
    CourseQuery,
    OptimizeConstraints,
    OptimizeRequest,
    Plan,
    PlanItem,
    PlanItemAddRequest,
    PlanItemReplaceRequest,
    PlanSettings,
    TimeSlot,
)
from plans import store, tools
from routers import plans as plans_router

HEADERS = {"X-Client-Id": "client-tools-0001"}
FIXED_TS = "2026-01-01T00:00:00+00:00"


def make_item(
    code,
    slots,
    *,
    seq="01",
    credit=1.0,
    weeks=None,
    name=None,
    remaining=5,
    capacity=10,
):
    return PlanItem(
        course_code=code,
        seq_code=seq,
        name=code if name is None else name,
        credit=credit,
        time_slots=list(slots),
        weeks=list(weeks or []),
        capacity=capacity,
        remaining=remaining,
        source="catalog",
    )


def schedule_item(code, slots, *, seq="01", name=None, weeks=None):
    return PlanItem(
        course_code=code,
        seq_code=seq,
        name=code if name is None else name,
        time_slots=list(slots),
        weeks=list(weeks or []),
        capacity=0,
        enrolled=0,
        remaining=0,
        source="schedule",
    )


def slot(weekday, start, duration):
    return TimeSlot(weekday=weekday, start_period=start, duration=duration)


def make_plan(items):
    return Plan(
        id="plan-1",
        name="测试计划",
        items=list(items),
        created_at=FIXED_TS,
        updated_at=FIXED_TS,
    )


def resolver(mapping):
    async def _resolve(_client, course_code, seq_code):
        return mapping.get((course_code, seq_code))

    return _resolve


class TestSearchCourses(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.courses = [
            CourseInfo(
                course_code="C1",
                seq_code="01",
                name="课程一",
                credit=3.0,
                time_slots=[slot(1, 1, 2)],
                capacity=10,
                remaining=5,
                course_category="通识",
            ),
            CourseInfo(
                course_code="C2",
                seq_code="01",
                name="课程二",
                credit=1.0,
                time_slots=[slot(2, 9, 2)],
                capacity=10,
                remaining=0,
            ),
            CourseInfo(
                course_code="C3",
                seq_code="01",
                name="课程三",
                credit=2.0,
                time_slots=[slot(3, 5, 2)],
                capacity=10,
                remaining=2,
            ),
        ]

    async def _search(self, query):
        with patch(
            "plans.tools.fetch_available_courses",
            new=AsyncMock(return_value=self.courses),
        ):
            return await tools.search_courses(object(), query)

    async def test_weekday_filter(self):
        result = await self._search(CourseQuery(weekdays=[1, 3]))
        self.assertEqual([c["course_code"] for c in result], ["C1", "C3"])

    async def test_period_range_filter(self):
        result = await self._search(
            CourseQuery(period_from=1, period_to=4)
        )
        self.assertEqual([c["course_code"] for c in result], ["C1"])

    async def test_credit_and_availability_filter(self):
        result = await self._search(
            CourseQuery(min_credit=2.0, only_available=True)
        )
        self.assertEqual([c["course_code"] for c in result], ["C1", "C3"])

    async def test_limit_and_offset(self):
        result = await self._search(CourseQuery(limit=1, offset=1))
        self.assertEqual([c["course_code"] for c in result], ["C2"])

    async def test_compact_summary_fields(self):
        result = await self._search(CourseQuery(limit=1))
        summary = result[0]
        for key in (
            "course_code",
            "seq_code",
            "name",
            "teachers",
            "credit",
            "time_slots",
            "remaining",
            "course_category",
            "restriction",
        ):
            self.assertIn(key, summary)
        self.assertEqual(summary["time_slots"][0]["weekday"], 1)


class TestPreview(unittest.TestCase):
    def test_preview_reports_conflict_and_metrics(self):
        plan = make_plan([make_item("A", [slot(1, 1, 2)])])
        candidate = make_item("B", [slot(1, 2, 2)])
        result = tools.preview_add(plan, candidate, PlanSettings())

        self.assertFalse(result.selectable)
        self.assertTrue(result.reasons)
        self.assertEqual(len(result.conflicts), 1)
        self.assertEqual(result.conflicts[0].overlap_periods, [2])
        self.assertEqual(result.would_add.course_code, "B")
        self.assertEqual(
            result.plan_metrics_after.days[0].occupied_periods, [1, 2, 3]
        )

    def test_preview_without_conflict_is_selectable(self):
        plan = make_plan([make_item("A", [slot(1, 1, 2)])])
        candidate = make_item("B", [slot(2, 5, 2)])
        result = tools.preview_add(plan, candidate, PlanSettings())
        self.assertTrue(result.selectable)
        self.assertEqual(result.conflicts, [])
        self.assertEqual(
            len(result.plan_metrics_after.free_weekdays), 5
        )


class StoreTestBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )


class TestBatchOperations(StoreTestBase):
    async def test_add_items_and_duplicate(self):
        plan = await store.create_plan("cid", "计划", [])
        mapping = {
            ("A", "01"): make_item("A", [slot(1, 1, 2)]),
            ("B", "01"): make_item("B", [slot(2, 5, 2)]),
        }
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            updated = await tools.add_items(
                "cid",
                plan.id,
                [
                    PlanItemAddRequest(course_code="A", seq_code="01"),
                    PlanItemAddRequest(course_code="B", seq_code="01"),
                ],
                client=object(),
            )
            self.assertEqual(
                sorted(i.course_code for i in updated.items), ["A", "B"]
            )

            with self.assertRaises(store.DuplicateItemError):
                await tools.add_items(
                    "cid",
                    plan.id,
                    [PlanItemAddRequest(course_code="A", seq_code="01")],
                    client=object(),
                )

    async def test_add_requires_login(self):
        plan = await store.create_plan("cid", "计划", [])
        with self.assertRaises(tools.LoginRequiredError):
            await tools.add_items(
                "cid",
                plan.id,
                [PlanItemAddRequest(course_code="A", seq_code="01")],
                client=None,
            )

    async def test_unknown_course_raises(self):
        plan = await store.create_plan("cid", "计划", [])
        with patch(
            "plans.tools.resolve_plan_item", new=resolver({})
        ):
            with self.assertRaises(tools.CourseResolutionError):
                await tools.add_items(
                    "cid",
                    plan.id,
                    [PlanItemAddRequest(course_code="X", seq_code="00")],
                    client=object(),
                )

    async def test_ineligible_requires_force(self):
        plan = await store.create_plan("cid", "计划", [])
        full = make_item("F", [slot(1, 1, 2)], remaining=0)
        with patch(
            "plans.tools.resolve_plan_item", new=resolver({("F", "01"): full})
        ):
            with self.assertRaises(tools.IneligibleItemError):
                await tools.add_items(
                    "cid",
                    plan.id,
                    [PlanItemAddRequest(course_code="F", seq_code="01")],
                    client=object(),
                )
            forced = await tools.add_items(
                "cid",
                plan.id,
                [
                    PlanItemAddRequest(
                        course_code="F", seq_code="01", force=True
                    )
                ],
                client=object(),
            )
            self.assertTrue(forced.items[0].forced)
            self.assertFalse(forced.items[0].selectable)

    async def test_replace_flag_replaces_all(self):
        plan = await store.create_plan("cid", "计划", [])
        mapping = {
            ("A", "01"): make_item("A", [slot(1, 1, 2)]),
            ("B", "01"): make_item("B", [slot(2, 5, 2)]),
        }
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            await tools.add_items(
                "cid",
                plan.id,
                [PlanItemAddRequest(course_code="A", seq_code="01")],
                client=object(),
            )
            replaced = await tools.add_items(
                "cid",
                plan.id,
                [PlanItemAddRequest(course_code="B", seq_code="01")],
                replace=True,
                client=object(),
            )
        self.assertEqual([i.course_code for i in replaced.items], ["B"])

    async def test_remove_items(self):
        plan = await store.create_plan("cid", "计划", [])
        mapping = {
            ("A", "01"): make_item("A", [slot(1, 1, 2)]),
            ("B", "01"): make_item("B", [slot(2, 5, 2)]),
        }
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            await tools.add_items(
                "cid",
                plan.id,
                [
                    PlanItemAddRequest(course_code="A", seq_code="01"),
                    PlanItemAddRequest(course_code="B", seq_code="01"),
                ],
                client=object(),
            )
        updated = await tools.remove_items(
            "cid", plan.id, [("A", "01")]
        )
        self.assertEqual([i.course_code for i in updated.items], ["B"])

        with self.assertRaises(store.ItemNotFoundError):
            await tools.remove_items("cid", plan.id, [("Z", "99")])

    async def test_replace_item(self):
        plan = await store.create_plan(
            "cid", "计划", [make_item("A", [slot(1, 1, 2)])]
        )
        new_item = make_item("C", [slot(3, 5, 2)])
        with patch(
            "plans.tools.resolve_plan_item",
            new=resolver({("C", "01"): new_item}),
        ):
            updated = await tools.replace_item(
                "cid",
                plan.id,
                "A",
                "01",
                PlanItemReplaceRequest(
                    old_course_code="A",
                    old_seq_code="01",
                    new_course_code="C",
                    new_seq_code="01",
                ),
                client=object(),
            )
        self.assertEqual([i.course_code for i in updated.items], ["C"])

    async def test_plan_metrics(self):
        plan = await store.create_plan(
            "cid", "计划", [make_item("A", [slot(1, 1, 2)], credit=3.0)]
        )
        metrics = await tools.plan_metrics("cid", plan.id)
        self.assertEqual(metrics.days[0].occupied_periods, [1, 2])
        self.assertAlmostEqual(metrics.total_credit, 3.0)


class TestSelectPreflight(StoreTestBase):
    async def _run(self, items, current):
        plan = await store.create_plan("cid", "计划", list(items))
        with patch(
            "plans.tools.schedule_items",
            new=AsyncMock(return_value=list(current)),
        ):
            return await tools.select_preflight(
                "cid", plan.id, client=object()
            )

    async def test_skips_courses_already_in_schedule(self):
        result = await self._run(
            [make_item("A", [slot(1, 1, 2)])],
            [schedule_item("A", [slot(3, 5, 2)])],
        )
        self.assertEqual([i.course_code for i in result.skipped], ["A"])
        self.assertEqual(result.candidates, [])
        self.assertEqual(result.failed, [])
        self.assertIn("已在当前课表中", result.skipped[0].reasons[0])

    async def test_fails_on_conflict_with_schedule(self):
        result = await self._run(
            [make_item("B", [slot(1, 1, 2)])],
            [schedule_item("A", [slot(1, 1, 2)])],
        )
        self.assertEqual([i.course_code for i in result.failed], ["B"])
        self.assertEqual(result.candidates, [])
        self.assertTrue(
            any("时间冲突" in reason for reason in result.failed[0].reasons)
        )

    async def test_candidate_conflict_keeps_first(self):
        result = await self._run(
            [
                make_item("C", [slot(1, 1, 2)]),
                make_item("D", [slot(1, 2, 2)]),
            ],
            [],
        )
        self.assertEqual([i.course_code for i in result.candidates], ["C"])
        self.assertEqual([i.course_code for i in result.failed], ["D"])
        self.assertTrue(
            any("时间冲突" in reason for reason in result.failed[0].reasons)
        )

    async def test_empty_plan_returns_empty_groups(self):
        result = await self._run([], [schedule_item("A", [slot(1, 1, 2)])])
        self.assertEqual(result.candidates, [])
        self.assertEqual(result.skipped, [])
        self.assertEqual(result.failed, [])

    async def test_ineligible_remaining_goes_to_failed(self):
        result = await self._run(
            [make_item("F", [slot(2, 5, 2)], remaining=0)], []
        )
        self.assertEqual([i.course_code for i in result.failed], ["F"])
        self.assertTrue(
            any("课余量" in reason for reason in result.failed[0].reasons)
        )

    async def test_requires_login(self):
        plan = await store.create_plan("cid", "计划", [])
        with self.assertRaises(tools.LoginRequiredError):
            await tools.select_preflight("cid", plan.id, client=None)


def make_app():
    app = FastAPI()
    app.add_middleware(SessionMiddleware, secret_key="test-secret", max_age=None)
    app.include_router(plans_router.router, prefix="/api")
    return app


class PlansToolsApiBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )

        self._patchers = [
            patch("routers.plans.is_logged_in", new=AsyncMock(return_value=True)),
            patch.object(
                plans_router.client_manager,
                "get_or_create",
                new=AsyncMock(return_value=object()),
            ),
        ]
        for patcher in self._patchers:
            patcher.start()
            self.addCleanup(patcher.stop)

        self.client = TestClient(make_app())

    def create_plan(self):
        resp = self.client.post(
            "/api/plans", json={"name": "计划"}, headers=HEADERS
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["data"]["id"]


class TestToolsEndpoints(PlansToolsApiBase):
    def test_preview_endpoint(self):
        plan_id = self.create_plan()
        candidate = make_item("B", [slot(1, 2, 2)])
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=candidate),
        ):
            resp = self.client.post(
                f"/api/plans/{plan_id}/preview",
                json={"course_code": "B", "seq_code": "01"},
                headers=HEADERS,
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertIn("selectable", data)
        self.assertEqual(data["would_add"]["course_code"], "B")

    def test_preview_unknown_course(self):
        plan_id = self.create_plan()
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=None),
        ):
            resp = self.client.post(
                f"/api/plans/{plan_id}/preview",
                json={"course_code": "X", "seq_code": "00"},
                headers=HEADERS,
            )
        self.assertEqual(resp.status_code, 422)

    def test_preview_missing_plan(self):
        resp = self.client.post(
            "/api/plans/missing/preview",
            json={"course_code": "B", "seq_code": "01"},
            headers=HEADERS,
        )
        self.assertEqual(resp.status_code, 404)

    def test_batch_add_and_duplicate(self):
        plan_id = self.create_plan()
        mapping = {
            ("A", "01"): make_item("A", [slot(1, 1, 2)]),
            ("B", "01"): make_item("B", [slot(2, 5, 2)]),
        }
        payload = {
            "items": [
                {"course_code": "A", "seq_code": "01"},
                {"course_code": "B", "seq_code": "01"},
            ]
        }
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            resp = self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json=payload,
                headers=HEADERS,
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            self.assertEqual(len(resp.json()["data"]["items"]), 2)

            duplicate = self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={"items": [{"course_code": "A", "seq_code": "01"}]},
                headers=HEADERS,
            )
        self.assertEqual(duplicate.status_code, 409)

    def test_batch_unknown_course(self):
        plan_id = self.create_plan()
        with patch("plans.tools.resolve_plan_item", new=resolver({})):
            resp = self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={"items": [{"course_code": "X", "seq_code": "00"}]},
                headers=HEADERS,
            )
        self.assertEqual(resp.status_code, 422)

    def test_remove_batch(self):
        plan_id = self.create_plan()
        mapping = {("A", "01"): make_item("A", [slot(1, 1, 2)])}
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={"items": [{"course_code": "A", "seq_code": "01"}]},
                headers=HEADERS,
            )
        resp = self.client.post(
            f"/api/plans/{plan_id}/items/remove-batch",
            json={"items": [{"course_code": "A", "seq_code": "01"}]},
            headers=HEADERS,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()["data"]["items"], [])

        missing = self.client.post(
            f"/api/plans/{plan_id}/items/remove-batch",
            json={"items": [{"course_code": "A", "seq_code": "01"}]},
            headers=HEADERS,
        )
        self.assertEqual(missing.status_code, 404)

    def test_replace_endpoint(self):
        plan_id = self.create_plan()
        with patch(
            "plans.tools.resolve_plan_item",
            new=resolver({("A", "01"): make_item("A", [slot(1, 1, 2)])}),
        ):
            self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={"items": [{"course_code": "A", "seq_code": "01"}]},
                headers=HEADERS,
            )
        with patch(
            "plans.tools.resolve_plan_item",
            new=resolver({("C", "01"): make_item("C", [slot(3, 5, 2)])}),
        ):
            resp = self.client.post(
                f"/api/plans/{plan_id}/items/replace",
                json={
                    "old_course_code": "A",
                    "old_seq_code": "01",
                    "new_course_code": "C",
                    "new_seq_code": "01",
                },
                headers=HEADERS,
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(
            [i["course_code"] for i in resp.json()["data"]["items"]], ["C"]
        )

    def test_metrics_endpoint(self):
        plan_id = self.create_plan()
        with patch(
            "plans.tools.resolve_plan_item",
            new=resolver(
                {("A", "01"): make_item("A", [slot(1, 1, 2)], weeks=[1])}
            ),
        ):
            self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={"items": [{"course_code": "A", "seq_code": "01"}]},
                headers=HEADERS,
            )
        resp = self.client.get(
            f"/api/plans/{plan_id}/metrics", headers=HEADERS
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual(len(data["days"]), 7)
        self.assertEqual(data["days"][0]["occupied_periods"], [1, 2])
        self.assertIn(1, data["evening_free_weekdays"])

        week_two = self.client.get(
            f"/api/plans/{plan_id}/metrics?week=2", headers=HEADERS
        ).json()["data"]
        self.assertEqual(week_two["days"][0]["occupied_periods"], [])

    def test_metrics_missing_plan(self):
        resp = self.client.get("/api/plans/missing/metrics", headers=HEADERS)
        self.assertEqual(resp.status_code, 404)

    def _optimize(self, body):
        courses = [
            CourseInfo(
                course_code="C1",
                seq_code="01",
                name="课程一",
                credit=2.0,
                time_slots=[slot(1, 1, 2)],
                capacity=10,
                remaining=5,
                course_category="通识",
            ),
            CourseInfo(
                course_code="C2",
                seq_code="01",
                name="课程二",
                credit=2.0,
                time_slots=[slot(2, 5, 2)],
                capacity=10,
                remaining=5,
            ),
        ]
        with patch(
            "plans.tools.fetch_available_courses",
            new=AsyncMock(return_value=courses),
        ):
            return self.client.post(
                f"/api/plans/{self.plan_id}/optimize",
                json=body,
                headers=HEADERS,
            )

    def test_optimize_endpoint(self):
        self.plan_id = self.create_plan()
        resp = self._optimize(
            {
                "candidate_limit": 10,
                "constraints": {
                    "max_credit": 2.0,
                    "preferred_categories": ["通识"],
                },
            }
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual([i["course_code"] for i in data["selected"]], ["C1"])
        self.assertFalse(data["applied"])
        self.assertFalse(any("s2" in note for note in data["notes"]))

    def test_optimize_apply_writes_versioned_plan(self):
        self.plan_id = self.create_plan()
        resp = self._optimize({"apply": True})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertTrue(data["applied"])
        self.assertTrue(any("版本化写入" in note for note in data["notes"]))

        plan = self.client.get(
            f"/api/plans/{self.plan_id}", headers=HEADERS
        ).json()["data"]
        self.assertEqual(
            sorted(item["course_code"] for item in plan["items"]), ["C1", "C2"]
        )

    def test_optimize_preserves_pinned_items(self):
        self.plan_id = self.create_plan()
        mapping = {("P1", "01"): make_item("P1", [slot(4, 7, 2)], name="锁定课")}
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            added = self.client.post(
                f"/api/plans/{self.plan_id}/items/batch",
                json={"items": [{"course_code": "P1", "seq_code": "01"}]},
                headers=HEADERS,
            )
            self.assertEqual(added.status_code, 200, added.text)
        locked = self.client.patch(
            f"/api/plans/{self.plan_id}/items/P1/01",
            json={"locked": True},
            headers=HEADERS,
        )
        self.assertEqual(locked.status_code, 200, locked.text)

        resp = self._optimize({"apply": True})
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertTrue(data["applied"])
        self.assertTrue(any("保留" in note for note in data["notes"]))

        plan = self.client.get(
            f"/api/plans/{self.plan_id}", headers=HEADERS
        ).json()["data"]
        self.assertEqual(
            sorted(item["course_code"] for item in plan["items"]),
            ["C1", "C2", "P1"],
        )

    def test_optimize_missing_plan(self):
        self.plan_id = "missing"
        resp = self._optimize({})
        self.assertEqual(resp.status_code, 404)


class TestSelectPreflightEndpoint(PlansToolsApiBase):
    def _seed(self, plan_id, mapping, codes):
        with patch("plans.tools.resolve_plan_item", new=resolver(mapping)):
            resp = self.client.post(
                f"/api/plans/{plan_id}/items/batch",
                json={
                    "items": [
                        {"course_code": code, "seq_code": "01"}
                        for code in codes
                    ]
                },
                headers=HEADERS,
            )
        self.assertEqual(resp.status_code, 200, resp.text)

    def test_endpoint_returns_three_groups(self):
        plan_id = self.create_plan()
        mapping = {
            ("A", "01"): make_item("A", [slot(3, 1, 2)]),
            ("B", "01"): make_item("B", [slot(4, 1, 2)]),
            ("D", "01"): make_item("D", [slot(1, 1, 2)]),
        }
        self._seed(plan_id, mapping, ["A", "B", "D"])
        current = [
            schedule_item("A", [slot(2, 5, 2)]),
            schedule_item("S", [slot(1, 1, 2)]),
        ]

        not_select = AsyncMock(
            side_effect=AssertionError("不得调用真实选课端点")
        )
        not_batch = AsyncMock(
            side_effect=AssertionError("不得调用真实选课端点")
        )
        with patch(
            "plans.tools.schedule_items",
            new=AsyncMock(return_value=current),
        ), patch("routers.courses.select_course", new=not_select), patch(
            "routers.courses.select_courses_batch", new=not_batch
        ):
            resp = self.client.get(
                f"/api/plans/{plan_id}/select-preflight", headers=HEADERS
            )

        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual(
            [i["course_code"] for i in data["candidates"]], ["B"]
        )
        self.assertEqual([i["course_code"] for i in data["skipped"]], ["A"])
        self.assertEqual([i["course_code"] for i in data["failed"]], ["D"])
        self.assertTrue(
            any("时间冲突" in r for r in data["failed"][0]["reasons"])
        )
        not_select.assert_not_called()
        not_batch.assert_not_called()

    def test_endpoint_requires_login(self):
        plan_id = self.create_plan()
        with patch(
            "routers.plans.is_logged_in",
            new=AsyncMock(return_value=False),
        ):
            resp = self.client.get(
                f"/api/plans/{plan_id}/select-preflight", headers=HEADERS
            )
        self.assertEqual(resp.status_code, 401)
        self.assertFalse(resp.json()["success"])

    def test_endpoint_missing_plan(self):
        resp = self.client.get(
            "/api/plans/missing/select-preflight", headers=HEADERS
        )
        self.assertEqual(resp.status_code, 404)

    def test_endpoint_schedule_failure_returns_502(self):
        plan_id = self.create_plan()
        with patch(
            "plans.tools.schedule_items",
            new=AsyncMock(side_effect=RuntimeError("schedule down")),
        ):
            resp = self.client.get(
                f"/api/plans/{plan_id}/select-preflight", headers=HEADERS
            )
        self.assertEqual(resp.status_code, 502)
        self.assertFalse(resp.json()["success"])

    def test_endpoint_empty_plan(self):
        plan_id = self.create_plan()
        with patch(
            "plans.tools.schedule_items",
            new=AsyncMock(
                return_value=[schedule_item("A", [slot(1, 1, 2)])]
            ),
        ):
            resp = self.client.get(
                f"/api/plans/{plan_id}/select-preflight", headers=HEADERS
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(
            resp.json()["data"],
            {"candidates": [], "skipped": [], "failed": []},
        )


if __name__ == "__main__":
    unittest.main()
