"""模拟课表 API 测试（T4：CRUD / 设置 / 加课错误码）。"""

import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from models.schemas import PlanItem, ScheduleCourse, TimeSlot
from routers import plans as plans_router

HEADERS_A = {"X-Client-Id": "client-api-0001"}
HEADERS_B = {"X-Client-Id": "client-api-0002"}
HEADERS_C = {"X-Client-Id": "client-api-0003"}


def make_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(SessionMiddleware, secret_key="test-secret", max_age=None)
    app.include_router(plans_router.router, prefix="/api")
    return app


class PlansApiTestBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )

        # 默认视为已登录，并使用假的教务客户端；测试内不触发真实网络。
        self._patchers = [
            patch(
                "routers.plans.is_logged_in",
                new=AsyncMock(return_value=True),
            ),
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

    def create_plan(self, name="计划", headers=HEADERS_A):
        resp = self.client.post(
            "/api/plans", json={"name": name}, headers=headers
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["data"]


class TestPlanApiCrud(PlansApiTestBase):
    def test_crud_flow(self):
        plan = self.create_plan("我的计划")
        plan_id = plan["id"]

        listing = self.client.get("/api/plans", headers=HEADERS_A).json()
        self.assertTrue(listing["success"])
        self.assertEqual(len(listing["data"]), 1)
        self.assertEqual(listing["data"][0]["id"], plan_id)

        detail = self.client.get(f"/api/plans/{plan_id}", headers=HEADERS_A)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["data"]["name"], "我的计划")

        renamed = self.client.patch(
            f"/api/plans/{plan_id}", json={"name": "改名"}, headers=HEADERS_A
        )
        self.assertEqual(renamed.json()["data"]["name"], "改名")

        copied = self.client.post(
            f"/api/plans/{plan_id}/duplicate", headers=HEADERS_A
        )
        self.assertEqual(copied.status_code, 200)
        self.assertNotEqual(copied.json()["data"]["id"], plan_id)

        deleted = self.client.delete(f"/api/plans/{plan_id}", headers=HEADERS_A)
        self.assertEqual(deleted.json()["data"], {"deleted": True})
        self.assertEqual(
            self.client.get(f"/api/plans/{plan_id}", headers=HEADERS_A).status_code,
            404,
        )

    def test_plan_not_found(self):
        self.assertEqual(
            self.client.get("/api/plans/missing", headers=HEADERS_A).status_code,
            404,
        )
        self.assertEqual(
            self.client.patch(
                "/api/plans/missing", json={"name": "x"}, headers=HEADERS_A
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.delete("/api/plans/missing", headers=HEADERS_A).status_code,
            404,
        )
        self.assertEqual(
            self.client.post(
                "/api/plans/missing/duplicate", headers=HEADERS_A
            ).status_code,
            404,
        )

    def test_client_id_isolation(self):
        self.create_plan("A 的计划", headers=HEADERS_A)
        listing_b = self.client.get("/api/plans", headers=HEADERS_B).json()
        self.assertEqual(listing_b["data"], [])

    def test_create_from_schedule_only_takes_prefab_items(self):
        prefab = PlanItem(
            course_code="CS101",
            seq_code="01",
            name="程序设计",
            credit=4.0,
            course_property="必修",
            source="schedule",
            prefab=True,
        )
        non_prefab = PlanItem(
            course_code="ART200",
            seq_code="02",
            name="艺术鉴赏",
            credit=2.0,
            course_property="选修",
            source="schedule",
            prefab=False,
        )
        with patch(
            "routers.plans.schedule_items",
            new=AsyncMock(return_value=[prefab, non_prefab]),
        ):
            resp = self.client.post(
                "/api/plans",
                json={"name": "新计划", "from_schedule": True},
                headers=HEADERS_A,
            )
        self.assertEqual(resp.status_code, 200, resp.text)
        items = resp.json()["data"]["items"]
        self.assertEqual([item["course_code"] for item in items], ["CS101"])
        self.assertTrue(items[0]["prefab"])
        self.assertEqual(items[0]["course_property"], "必修")


class TestPlanSettingsApi(PlansApiTestBase):
    def test_get_settings_returns_12_periods(self):
        # 该路径不能被 /plans/{plan_id} 抢先匹配
        resp = self.client.get("/api/plans/settings", headers=HEADERS_A)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()["data"]
        self.assertEqual(len(data["periods"]), 12)
        self.assertIn("stress_weights", data)
        self.assertIn("sleep_wash_minutes", data)
        # 任务 007 基本要求字段带默认值。
        self.assertEqual(data["campus_transfer_minutes"], 30)
        self.assertIn("英语", data["required_courses"])
        self.assertIn("候选课表", data["extra_notes"])

    def test_put_settings_roundtrip(self):
        current = self.client.get(
            "/api/plans/settings", headers=HEADERS_A
        ).json()["data"]
        current["sleep_wash_minutes"] = 480
        current["nap_sufficient_minutes"] = 45
        resp = self.client.put(
            "/api/plans/settings", json=current, headers=HEADERS_A
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(resp.json()["data"]["sleep_wash_minutes"], 480)

        reloaded = self.client.get(
            "/api/plans/settings", headers=HEADERS_A
        ).json()["data"]
        self.assertEqual(reloaded["nap_sufficient_minutes"], 45)


class TestPlanItemsApi(PlansApiTestBase):
    def test_add_duplicate_unknown_remove_and_patch(self):
        plan = self.create_plan()
        plan_id = plan["id"]
        item = PlanItem(
            course_code="CS101",
            seq_code="01",
            name="程序设计",
            credit=4.0,
            capacity=10,
            remaining=5,
            source="catalog",
        )

        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=item),
        ):
            added = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "CS101", "seq_code": "01"},
                headers=HEADERS_A,
            )
            self.assertEqual(added.status_code, 200, added.text)
            self.assertEqual(len(added.json()["data"]["items"]), 1)

            duplicate = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "CS101", "seq_code": "01"},
                headers=HEADERS_A,
            )
            self.assertEqual(duplicate.status_code, 409)

        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=None),
        ):
            unknown = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "NOPE", "seq_code": "00"},
                headers=HEADERS_A,
            )
            self.assertEqual(unknown.status_code, 422)

        patched = self.client.patch(
            f"/api/plans/{plan_id}/items/CS101/01",
            json={"locked": True, "required": True},
            headers=HEADERS_A,
        )
        self.assertEqual(patched.status_code, 200, patched.text)
        target = patched.json()["data"]["items"][0]
        self.assertTrue(target["locked"])
        self.assertTrue(target["required"])

        prefab_patch = self.client.patch(
            f"/api/plans/{plan_id}/items/CS101/01",
            json={"prefab": True},
            headers=HEADERS_A,
        )
        self.assertEqual(prefab_patch.status_code, 200, prefab_patch.text)
        self.assertTrue(prefab_patch.json()["data"]["items"][0]["prefab"])

        empty_patch = self.client.patch(
            f"/api/plans/{plan_id}/items/CS101/01",
            json={},
            headers=HEADERS_A,
        )
        self.assertEqual(empty_patch.status_code, 400)

        removed = self.client.delete(
            f"/api/plans/{plan_id}/items/CS101/01", headers=HEADERS_A
        )
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(removed.json()["data"]["items"], [])

        missing = self.client.delete(
            f"/api/plans/{plan_id}/items/CS101/01", headers=HEADERS_A
        )
        self.assertEqual(missing.status_code, 404)

    def test_ineligible_requires_force(self):
        plan = self.create_plan()
        plan_id = plan["id"]
        ineligible = PlanItem(
            course_code="FULL01",
            seq_code="01",
            name="已满课程",
            capacity=10,
            remaining=0,
            source="catalog",
        )

        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=ineligible),
        ):
            rejected = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "FULL01", "seq_code": "01"},
                headers=HEADERS_A,
            )
            self.assertEqual(rejected.status_code, 422, rejected.text)
            self.assertIn("不可选", rejected.json()["error"])

            forced = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={
                    "course_code": "FULL01",
                    "seq_code": "01",
                    "force": True,
                },
                headers=HEADERS_A,
            )
            self.assertEqual(forced.status_code, 200, forced.text)
            saved = forced.json()["data"]["items"][0]
            self.assertTrue(saved["forced"])
            self.assertFalse(saved["selectable"])
            self.assertTrue(saved["select_reasons"])

        # force 不跳过课程存在性校验。
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=None),
        ):
            unknown = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "NOPE", "seq_code": "00", "force": True},
                headers=HEADERS_A,
            )
            self.assertEqual(unknown.status_code, 422)

    def test_settings_change_updates_plan_detail_eligibility(self):
        plan = self.create_plan()
        plan_id = plan["id"]
        restricted = PlanItem(
            course_code="REST01",
            seq_code="01",
            name="受限课",
            capacity=10,
            remaining=5,
            source="catalog",
            restriction="仅限计算机科学与技术专业",
        )
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=restricted),
        ):
            added = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "REST01", "seq_code": "01"},
                headers=HEADERS_A,
            )
            self.assertEqual(added.status_code, 200, added.text)

        settings_data = self.client.get(
            "/api/plans/settings", headers=HEADERS_A
        ).json()["data"]
        settings_data["my_major"] = "数学与应用数学"
        saved = self.client.put(
            "/api/plans/settings", json=settings_data, headers=HEADERS_A
        )
        self.assertEqual(saved.status_code, 200, saved.text)

        detail = self.client.get(f"/api/plans/{plan_id}", headers=HEADERS_A)
        self.assertEqual(detail.status_code, 200)
        saved_item = detail.json()["data"]["items"][0]
        # 任务 007 s2：专业限制只作软提示，不再翻转 selectable。
        self.assertTrue(saved_item["selectable"])
        self.assertTrue(
            any("专业限制提示" in reason for reason in saved_item["select_reasons"])
        )

    def test_forced_can_be_revoked(self):
        plan = self.create_plan()
        plan_id = plan["id"]
        full = PlanItem(
            course_code="FULL01",
            seq_code="01",
            name="已满课程",
            capacity=10,
            remaining=0,
            source="catalog",
        )
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=full),
        ):
            forced = self.client.post(
                f"/api/plans/{plan_id}/items",
                json={"course_code": "FULL01", "seq_code": "01", "force": True},
                headers=HEADERS_A,
            )
            self.assertEqual(forced.status_code, 200, forced.text)
            self.assertTrue(forced.json()["data"]["items"][0]["forced"])

            revoked = self.client.patch(
                f"/api/plans/{plan_id}/items/FULL01/01",
                json={"forced": False},
                headers=HEADERS_A,
            )
            self.assertEqual(revoked.status_code, 200, revoked.text)
            item = revoked.json()["data"]["items"][0]
            self.assertFalse(item["forced"])
            self.assertFalse(item["selectable"])

            analysis = self.client.get(
                f"/api/plans/{plan_id}/analysis", headers=HEADERS_A
            )
            self.assertEqual(analysis.status_code, 200, analysis.text)
            self.assertEqual(
                analysis.json()["data"]["items"][0]["probability"], 0.0
            )

    def test_add_item_to_missing_plan(self):
        with patch(
            "routers.plans.resolve_plan_item",
            new=AsyncMock(return_value=None),
        ):
            resp = self.client.post(
                "/api/plans/missing/items",
                json={"course_code": "CS101", "seq_code": "01"},
                headers=HEADERS_A,
            )
        self.assertEqual(resp.status_code, 404)


class TestEnsureDefaultApi(PlansApiTestBase):
    def test_ensure_default_idempotent(self):
        course = ScheduleCourse(
            course_code="CS101",
            seq_code="01",
            name="程序设计",
            time_slots=[TimeSlot(weekday=1, start_period=1, duration=2)],
            week_desc="1-16周",
        )
        with patch(
            "plans.store.fetch_user_schedule",
            new=AsyncMock(return_value=[course]),
        ):
            first = self.client.post(
                "/api/plans/ensure-default", headers=HEADERS_C
            )
            self.assertEqual(first.status_code, 200, first.text)
            body = first.json()["data"]
            self.assertTrue(body["created"])
            self.assertEqual(body["plan"]["name"], "当前课表")

            second = self.client.post(
                "/api/plans/ensure-default", headers=HEADERS_C
            )
            self.assertEqual(second.status_code, 200)
            body2 = second.json()["data"]
            self.assertFalse(body2["created"])
            self.assertIsNone(body2["plan"])

        self.assertEqual(
            len(self.client.get("/api/plans", headers=HEADERS_C).json()["data"]), 1
        )


if __name__ == "__main__":
    unittest.main()
