"""计划版本历史测试（T3）。

覆盖：每次变更生成版本、上限裁剪、回滚生成新版本、批量/替换单快照、
AI 来源标记、并发串行化、损坏历史不影响计划主体、计划详情不含 history。
"""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from models.schemas import PlanItem
from plans import store
from routers import plans as plans_router

HEADERS = {"X-Client-Id": "client-version-0001"}


def make_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(SessionMiddleware, secret_key="test-secret", max_age=None)
    app.include_router(plans_router.router, prefix="/api")
    return app


class PlanVersionStoreBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )
        self.cid = "client-version-store"

    def make_item(self, code="MATH101", seq="01", **overrides):
        data = dict(
            course_code=code,
            seq_code=seq,
            name=f"课程{code}",
            credit=3.0,
            source="catalog",
        )
        data.update(overrides)
        return PlanItem(**data)

    async def versions(self, plan_id):
        return await store.list_versions(self.cid, plan_id)


class TestVersionRecording(PlanVersionStoreBase):
    async def test_each_change_creates_version(self):
        plan = await store.create_plan(self.cid, "我的计划")
        pid = plan.id

        versions = await self.versions(pid)
        self.assertEqual(len(versions), 1)
        self.assertEqual(versions[0].label, "创建计划")
        self.assertEqual(versions[0].source, "manual")
        self.assertEqual(versions[0].item_count, 0)

        await store.add_item(self.cid, pid, self.make_item("A101"))
        await store.patch_item(self.cid, pid, "A101", "01", locked=True)
        await store.rename_plan(self.cid, pid, "新名字")
        await store.remove_item(self.cid, pid, "A101", "01")

        versions = await self.versions(pid)
        self.assertEqual(len(versions), 5)
        labels = [v.label for v in versions]
        self.assertTrue(labels[0].startswith("移除课程"))
        self.assertTrue(any(label.startswith("添加课程") for label in labels))
        self.assertTrue(any(label.startswith("更新课程") for label in labels))
        self.assertTrue(any(label.startswith("重命名计划") for label in labels))
        self.assertTrue(all(v.source == "manual" for v in versions))

        # 快照保留变更后的完整内容，可用 get_version 取回。
        added = next(v for v in versions if v.label.startswith("添加课程"))
        detail = await store.get_version(self.cid, pid, added.version_id)
        self.assertEqual(detail.plan.id, pid)
        self.assertEqual(len(detail.plan.items), 1)
        self.assertEqual(detail.plan.items[0].course_code, "A101")

    async def test_ai_source_recorded(self):
        plan = await store.create_plan(
            self.cid, "AI 计划", source="ai", label="AI 创建计划"
        )
        await store.add_item(
            self.cid, plan.id, self.make_item("AI101"), source="ai"
        )
        versions = await self.versions(plan.id)
        self.assertEqual(len(versions), 2)
        self.assertEqual(versions[0].source, "ai")
        self.assertEqual(versions[1].source, "ai")

    async def test_batch_and_replace_are_single_versions(self):
        plan = await store.create_plan(self.cid, "批量计划", [self.make_item("A")])
        pid = plan.id

        await store.add_items(
            self.cid,
            pid,
            [self.make_item("B"), self.make_item("C")],
            replace=True,
        )
        versions = await self.versions(pid)
        self.assertEqual(len(versions), 2)
        self.assertEqual(versions[0].label, "替换为 2 门课程")
        self.assertEqual(versions[0].item_count, 2)

        await store.remove_items(self.cid, pid, [("B", "01"), ("C", "01")])
        versions = await self.versions(pid)
        self.assertEqual(len(versions), 3)
        self.assertEqual(versions[0].label, "批量移除 2 门课程")
        self.assertEqual(versions[0].item_count, 0)

        plan = await store.get_plan(self.cid, pid)
        self.assertEqual(plan.items, [])

    async def test_replace_item_keeps_position_single_version(self):
        plan = await store.create_plan(
            self.cid, "替换计划", [self.make_item("A"), self.make_item("B")]
        )
        pid = plan.id
        await store.replace_item(
            self.cid, pid, "A", "01", self.make_item("C")
        )
        versions = await self.versions(pid)
        self.assertEqual(len(versions), 2)
        self.assertTrue(versions[0].label.startswith("替换课程"))
        updated = await store.get_plan(self.cid, pid)
        self.assertEqual([i.course_code for i in updated.items], ["C", "B"])


class TestVersionCap(PlanVersionStoreBase):
    async def test_trim_to_max_versions(self):
        plan = await store.create_plan(self.cid, "上限计划")
        pid = plan.id
        for index in range(60):
            await store.rename_plan(self.cid, pid, f"n{index}")

        versions = await self.versions(pid)
        self.assertEqual(len(versions), store.MAX_VERSIONS)
        # 61 条版本裁掉最早 11 条：最早保留的是第 10 次重命名（n10）。
        self.assertEqual(versions[-1].label, "重命名计划：n10")
        self.assertEqual(versions[0].label, "重命名计划：n59")
        self.assertEqual((await store.get_plan(self.cid, pid)).name, "n59")


class TestVersionRestore(PlanVersionStoreBase):
    async def test_restore_creates_new_version(self):
        plan = await store.create_plan(self.cid, "恢复计划")
        pid = plan.id
        await store.add_item(self.cid, pid, self.make_item("A"))
        await store.add_item(self.cid, pid, self.make_item("B"))

        versions = await self.versions(pid)
        target = next(
            v for v in versions
            if v.label.startswith("添加课程") and v.item_count == 1
        )

        restored = await store.restore_version(self.cid, pid, target.version_id)
        self.assertEqual(restored.name, "恢复计划")
        self.assertEqual([i.course_code for i in restored.items], ["A"])

        versions = await self.versions(pid)
        self.assertEqual(len(versions), 4)
        self.assertTrue(versions[0].label.startswith("回滚到版本"))
        self.assertEqual(versions[0].source, "manual")
        self.assertEqual(versions[0].item_count, 1)

    async def test_restore_ai_source(self):
        plan = await store.create_plan(self.cid, "AI 恢复")
        pid = plan.id
        first = (await self.versions(pid))[0]
        await store.rename_plan(self.cid, pid, "改名")
        await store.restore_version(
            self.cid, pid, first.version_id, source="ai", label="AI 回滚"
        )
        versions = await self.versions(pid)
        self.assertEqual(versions[0].source, "ai")
        self.assertEqual(versions[0].label, "AI 回滚")

    async def test_missing_plan_or_version(self):
        plan = await store.create_plan(self.cid, "计划")
        with self.assertRaises(store.PlanNotFoundError):
            await store.list_versions(self.cid, "missing")
        with self.assertRaises(store.PlanNotFoundError):
            await store.restore_version(self.cid, "missing", "v")
        with self.assertRaises(store.VersionNotFoundError):
            await store.restore_version(self.cid, plan.id, "missing")


class TestVersionResilience(PlanVersionStoreBase):
    async def test_corrupt_history_does_not_affect_plan(self):
        plan = await store.create_plan(self.cid, "健壮计划", [self.make_item("A")])
        pid = plan.id

        path = store._state_path(self.cid)
        payload = json.loads(path.read_text(encoding="utf-8"))
        payload["history"] = {pid: [{"version_id": 123, "broken": True}]}
        path.write_text(json.dumps(payload), encoding="utf-8")

        current = await store.get_plan(self.cid, pid)
        self.assertIsNotNone(current)
        self.assertEqual(len(current.items), 1)
        self.assertEqual(await self.versions(pid), [])

        # 损坏历史被忽略后，新变更仍能正常记录。
        await store.add_item(self.cid, pid, self.make_item("B"))
        versions = await self.versions(pid)
        self.assertEqual(len(versions), 1)
        self.assertTrue(versions[0].label.startswith("添加课程"))

    async def test_non_object_history_ignored(self):
        plan = await store.create_plan(self.cid, "健壮计划二")
        path = store._state_path(self.cid)
        payload = json.loads(path.read_text(encoding="utf-8"))
        payload["history"] = "not-an-object"
        path.write_text(json.dumps(payload), encoding="utf-8")

        self.assertIsNotNone(await store.get_plan(self.cid, plan.id))
        self.assertEqual(await self.versions(plan.id), [])

    async def test_concurrent_changes_are_serialized(self):
        plan = await store.create_plan(self.cid, "并发计划")
        pid = plan.id

        async def add(index: int) -> None:
            await store.add_item(
                self.cid, pid, self.make_item(code=f"C{index:03d}")
            )

        await asyncio.gather(*(add(i) for i in range(10)))

        current = await store.get_plan(self.cid, pid)
        self.assertEqual(len(current.items), 10)
        versions = await self.versions(pid)
        self.assertEqual(len(versions), 11)
        self.assertEqual(len({v.version_id for v in versions}), 11)


class PlanVersionApiBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )
        self.client = TestClient(make_app())

    def create_plan(self, name="计划"):
        resp = self.client.post(
            "/api/plans", json={"name": name}, headers=HEADERS
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["data"]


class TestVersionApi(PlanVersionApiBase):
    def test_list_and_restore_without_history_in_plan_detail(self):
        plan = self.create_plan("接口计划")
        plan_id = plan["id"]
        self.client.patch(
            f"/api/plans/{plan_id}", json={"name": "改名"}, headers=HEADERS
        )

        listing = self.client.get(
            f"/api/plans/{plan_id}/versions", headers=HEADERS
        )
        self.assertEqual(listing.status_code, 200, listing.text)
        versions = listing.json()["data"]
        self.assertEqual(len(versions), 2)
        self.assertEqual(versions[0]["label"], "重命名计划：改名")
        self.assertNotIn("plan", versions[0])

        detail = self.client.get(f"/api/plans/{plan_id}", headers=HEADERS)
        self.assertEqual(detail.status_code, 200)
        self.assertNotIn("history", detail.json()["data"])

        target = versions[-1]["version_id"]
        restored = self.client.post(
            f"/api/plans/{plan_id}/versions/{target}/restore",
            headers=HEADERS,
        )
        self.assertEqual(restored.status_code, 200, restored.text)
        data = restored.json()["data"]
        self.assertEqual(data["name"], "接口计划")
        self.assertNotIn("history", data)

        versions = self.client.get(
            f"/api/plans/{plan_id}/versions", headers=HEADERS
        ).json()["data"]
        self.assertEqual(len(versions), 3)
        self.assertTrue(versions[0]["label"].startswith("回滚到版本"))

    def test_missing_plan_and_version(self):
        self.assertEqual(
            self.client.get(
                "/api/plans/missing/versions", headers=HEADERS
            ).status_code,
            404,
        )
        plan = self.create_plan()
        self.assertEqual(
            self.client.post(
                f"/api/plans/{plan['id']}/versions/nope/restore",
                headers=HEADERS,
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.post(
                "/api/plans/missing/versions/nope/restore", headers=HEADERS
            ).status_code,
            404,
        )


if __name__ == "__main__":
    unittest.main()
