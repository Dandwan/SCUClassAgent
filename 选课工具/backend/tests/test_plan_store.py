"""计划持久化测试（T2）。"""

import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from config import settings
from models.schemas import PlanItem, ScheduleCourse, TimeSlot
from plans import store


class PlanStoreTestBase(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )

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


class TestPlanCrud(PlanStoreTestBase):
    async def test_create_list_get_rename_duplicate_delete(self):
        cid = "client-test-0001"
        plan = await store.create_plan(cid, "我的计划")
        self.assertTrue(plan.id)
        self.assertEqual(plan.name, "我的计划")

        summaries = await store.list_plans(cid)
        self.assertEqual(len(summaries), 1)
        self.assertEqual(summaries[0].id, plan.id)

        got = await store.get_plan(cid, plan.id)
        self.assertIsNotNone(got)

        renamed = await store.rename_plan(cid, plan.id, "新名字")
        self.assertEqual(renamed.name, "新名字")

        copied = await store.duplicate_plan(cid, plan.id)
        self.assertNotEqual(copied.id, plan.id)
        self.assertEqual(copied.name, "新名字 副本")

        self.assertTrue(await store.delete_plan(cid, plan.id))
        self.assertIsNone(await store.get_plan(cid, plan.id))
        self.assertFalse(await store.delete_plan(cid, plan.id))

        self.assertIsNone(await store.rename_plan(cid, plan.id, "x"))
        self.assertIsNone(await store.duplicate_plan(cid, plan.id))

    async def test_add_remove_patch_item(self):
        cid = "client-test-0002"
        plan = await store.create_plan(cid, "计划")
        item = self.make_item()

        updated = await store.add_item(cid, plan.id, item)
        self.assertEqual(len(updated.items), 1)

        with self.assertRaises(store.DuplicateItemError):
            await store.add_item(cid, plan.id, self.make_item())

        patched = await store.patch_item(
            cid, plan.id, "MATH101", "01", locked=True, required=True
        )
        target = patched.items[0]
        self.assertTrue(target.locked)
        self.assertTrue(target.required)

        removed = await store.remove_item(cid, plan.id, "MATH101", "01")
        self.assertEqual(removed.items, [])

        with self.assertRaises(store.ItemNotFoundError):
            await store.remove_item(cid, plan.id, "MATH101", "01")

        with self.assertRaises(store.PlanNotFoundError):
            await store.add_item(cid, "missing", self.make_item())

    async def test_duplicate_plan_copies_items(self):
        cid = "client-test-0003"
        plan = await store.create_plan(cid, "计划", [self.make_item()])
        copied = await store.duplicate_plan(cid, plan.id)
        self.assertEqual(len(copied.items), 1)
        # 深拷贝：修改副本不影响原计划
        copied.items[0].locked = True
        original = await store.get_plan(cid, plan.id)
        self.assertFalse(original.items[0].locked)


class TestPlanStorage(PlanStoreTestBase):
    async def test_file_name_is_hashed_and_atomic(self):
        cid = "client-test-0004"
        await store.create_plan(cid, "计划")

        files = list(Path(self._tmp.name).iterdir())
        json_files = [p for p in files if p.suffix == ".json"]
        self.assertEqual(len(json_files), 1)
        self.assertEqual(len(json_files[0].stem), 32)
        self.assertNotIn(cid, json_files[0].name)

        # 没有残留临时文件
        self.assertEqual(list(Path(self._tmp.name).glob("*.tmp")), [])

        payload = json.loads(json_files[0].read_text(encoding="utf-8"))
        self.assertIn("settings", payload)
        self.assertIn("plans", payload)
        self.assertEqual(len(payload["plans"]), 1)

    async def test_corrupt_file_quarantined_and_recovered(self):
        cid = "client-test-0005"
        path = store._state_path(cid)
        os.makedirs(path.parent, exist_ok=True)
        path.write_text("{ this is not json", encoding="utf-8")

        self.assertEqual(await store.list_plans(cid), [])
        self.assertFalse(path.exists())
        corrupt = list(Path(self._tmp.name).glob("*.corrupt-*"))
        self.assertEqual(len(corrupt), 1)

        # 损坏恢复后仍可正常写入
        await store.create_plan(cid, "恢复后的计划")
        self.assertEqual(len(await store.list_plans(cid)), 1)

    async def test_two_clients_isolated(self):
        cid_a = "client-aaaa-0001"
        cid_b = "client-bbbb-0002"
        plan_a = await store.create_plan(cid_a, "A 的计划")

        self.assertEqual(await store.list_plans(cid_b), [])
        self.assertIsNone(await store.get_plan(cid_b, plan_a.id))
        self.assertEqual(len(await store.list_plans(cid_a)), 1)

    async def test_concurrent_writes_do_not_lose_data(self):
        cid = "client-test-0006"
        await asyncio.gather(
            store.create_plan(cid, "计划一"),
            store.create_plan(cid, "计划二"),
        )
        names = sorted(s.name for s in await store.list_plans(cid))
        self.assertEqual(names, ["计划一", "计划二"])


class TestPlanSettings(PlanStoreTestBase):
    async def test_default_settings_have_12_periods(self):
        cid = "client-test-0007"
        value = await store.get_settings(cid)
        self.assertEqual(len(value.periods), 12)
        self.assertEqual([p.period for p in value.periods], list(range(1, 13)))

    async def test_save_settings_roundtrip(self):
        cid = "client-test-0008"
        value = await store.get_settings(cid)
        updated = value.model_copy(update={"sleep_wash_minutes": 480})
        saved = await store.save_settings(cid, updated)
        self.assertEqual(saved.sleep_wash_minutes, 480)
        reloaded = await store.get_settings(cid)
        self.assertEqual(reloaded.sleep_wash_minutes, 480)


class TestEnsureDefaultPlan(PlanStoreTestBase):
    def make_schedule_course(self):
        return ScheduleCourse(
            course_code="CS101",
            seq_code="01",
            name="程序设计",
            teachers=["张三"],
            credit=4.0,
            time_slots=[TimeSlot(weekday=1, start_period=1, duration=2)],
            week_desc="1-16周",
        )

    async def test_creates_once_and_is_idempotent(self):
        cid = "client-test-0009"
        fake_client = object()
        with patch(
            "plans.store.fetch_user_schedule",
            new=AsyncMock(return_value=[self.make_schedule_course()]),
        ):
            created, plan = await store.ensure_default_plan(cid, fake_client)
            self.assertTrue(created)
            self.assertEqual(plan.name, "当前课表")
            self.assertEqual(plan.items[0].source, "schedule")
            self.assertEqual(plan.items[0].capacity, 0)
            self.assertEqual(plan.items[0].weeks, list(range(1, 17)))

            created_again, plan_again = await store.ensure_default_plan(
                cid, fake_client
            )
            self.assertFalse(created_again)
            self.assertIsNone(plan_again)

        self.assertEqual(len(await store.list_plans(cid)), 1)

    async def test_empty_schedule_writes_nothing(self):
        cid = "client-test-0010"
        with patch(
            "plans.store.fetch_user_schedule",
            new=AsyncMock(return_value=[]),
        ):
            created, plan = await store.ensure_default_plan(cid, object())
        self.assertFalse(created)
        self.assertIsNone(plan)
        self.assertEqual(await store.list_plans(cid), [])

    async def test_not_logged_in_returns_not_created(self):
        cid = "client-test-0011"
        created, plan = await store.ensure_default_plan(cid, None)
        self.assertFalse(created)
        self.assertIsNone(plan)
        self.assertEqual(await store.list_plans(cid), [])


if __name__ == "__main__":
    unittest.main()
