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
            cid, plan.id, "MATH101", "01", locked=True, required=True, prefab=True
        )
        target = patched.items[0]
        self.assertTrue(target.locked)
        self.assertTrue(target.required)
        self.assertTrue(target.prefab)

        unpatched = await store.patch_item(
            cid, plan.id, "MATH101", "01", prefab=False
        )
        self.assertFalse(unpatched.items[0].prefab)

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
        # 默认作息为四川大学作息表。
        self.assertEqual(value.periods[0].start, "08:15")
        self.assertEqual(value.periods[0].end, "09:00")
        self.assertEqual(value.periods[-1].start, "21:10")
        self.assertEqual(value.periods[-1].end, "21:55")

    async def test_default_settings_include_basic_requirements(self):
        cid = "client-test-0007b"
        value = await store.get_settings(cid)
        self.assertEqual(value.campus_transfer_minutes, 30)
        self.assertEqual(value.campus, "")
        self.assertEqual(value.expected_credits, 0)
        self.assertEqual(value.expected_course_count, 0)
        self.assertIn("英语", value.required_courses)
        self.assertIn("体育", value.required_courses)
        self.assertIn("有趣", value.preferred_tags)
        self.assertIn("早八", value.avoid_tags)
        self.assertIn("候选课表", value.extra_notes)
        self.assertIn("临时展示课表", value.extra_notes)
        self.assertIn("分析所有尽可能符合条件的课程", value.extra_notes)

    async def test_legacy_settings_json_loads_with_defaults(self):
        cid = "client-test-0007c"
        path = store._state_path(cid)
        os.makedirs(path.parent, exist_ok=True)
        path.write_text(
            json.dumps(
                {
                    "settings": {
                        "periods": [],
                        "sleep_wash_minutes": 480,
                        "nap_sufficient_minutes": 45,
                        "my_major": "计算机科学与技术",
                        "my_grade": "2024",
                    },
                    "plans": [],
                }
            ),
            encoding="utf-8",
        )
        value = await store.get_settings(cid)
        # 旧字段保留，新字段由默认值补齐。
        self.assertEqual(value.sleep_wash_minutes, 480)
        self.assertEqual(value.nap_sufficient_minutes, 45)
        self.assertEqual(value.my_major, "计算机科学与技术")
        self.assertEqual(len(value.periods), 12)
        self.assertEqual(value.campus_transfer_minutes, 30)
        self.assertIn("英语", value.required_courses)
        self.assertIn("候选课表", value.extra_notes)

    async def test_explicit_empty_new_fields_are_respected(self):
        cid = "client-test-0007d"
        value = await store.get_settings(cid)
        updated = value.model_copy(
            update={"extra_notes": "", "required_courses": [], "campus": "江安"}
        )
        saved = await store.save_settings(cid, updated)
        self.assertEqual(saved.extra_notes, "")
        self.assertEqual(saved.required_courses, [])
        self.assertEqual(saved.campus, "江安")
        reloaded = await store.get_settings(cid)
        self.assertEqual(reloaded.extra_notes, "")
        self.assertEqual(reloaded.required_courses, [])

    async def test_save_settings_roundtrip(self):
        cid = "client-test-0008"
        value = await store.get_settings(cid)
        updated = value.model_copy(update={"sleep_wash_minutes": 480})
        saved = await store.save_settings(cid, updated)
        self.assertEqual(saved.sleep_wash_minutes, 480)
        reloaded = await store.get_settings(cid)
        self.assertEqual(reloaded.sleep_wash_minutes, 480)


class TestEnsureDefaultPlan(PlanStoreTestBase):
    def make_schedule_course(self, course_property=""):
        return ScheduleCourse(
            course_code="CS101",
            seq_code="01",
            name="程序设计",
            teachers=["张三"],
            credit=4.0,
            course_property=course_property,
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

    async def test_current_schedule_keeps_all_and_marks_required_as_prefab(self):
        cid = "client-test-0009b"
        required = self.make_schedule_course(course_property="必修")
        elective = ScheduleCourse(
            course_code="ART200",
            seq_code="02",
            name="艺术鉴赏",
            credit=2.0,
            course_property="选修",
            time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)],
            week_desc="1-16周",
        )
        with patch(
            "plans.store.fetch_user_schedule",
            new=AsyncMock(return_value=[required, elective]),
        ):
            created, plan = await store.ensure_default_plan(cid, object())

        self.assertTrue(created)
        # 「当前课表」预置保留全部课程。
        self.assertEqual(len(plan.items), 2)
        by_code = {item.course_code: item for item in plan.items}
        self.assertTrue(by_code["CS101"].prefab)
        self.assertEqual(by_code["CS101"].course_property, "必修")
        self.assertFalse(by_code["ART200"].prefab)
        self.assertEqual(by_code["ART200"].course_property, "选修")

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
