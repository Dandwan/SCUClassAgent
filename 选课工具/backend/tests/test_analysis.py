"""分析引擎与分析端点测试（T3 / T4 分析部分）。"""

import asyncio
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from config import settings
from models.schemas import (
    PeriodTime,
    Plan,
    PlanItem,
    PlanSettings,
    StressWeights,
    TimeSlot,
)
from plans import store
from plans.analysis import analyze_plan
from routers import plans as plans_router

FIXED_TS = "2026-01-01T00:00:00+00:00"


def make_settings(
    stress_weights=None,
    sleep_wash_minutes=540,
    nap_sufficient_minutes=60,
    campus_transfer_minutes=30,
):
    return PlanSettings(
        periods=[PeriodTime(**p) for p in settings.default_period_times],
        sleep_wash_minutes=sleep_wash_minutes,
        nap_sufficient_minutes=nap_sufficient_minutes,
        stress_weights=stress_weights or StressWeights(),
        campus_transfer_minutes=campus_transfer_minutes,
    )


def make_item(
    code,
    slots,
    *,
    weeks=None,
    week_desc="",
    source="catalog",
    capacity=0,
    remaining=0,
    campus="",
    locked=False,
    required=False,
    name=None,
):
    return PlanItem(
        course_code=code,
        seq_code="01",
        name=code if name is None else name,
        time_slots=list(slots),
        weeks=list(weeks or []),
        week_desc=week_desc,
        source=source,
        capacity=capacity,
        remaining=remaining,
        campus=campus,
        locked=locked,
        required=required,
    )


def make_plan(items, plan_id="plan-1"):
    return Plan(
        id=plan_id,
        name="测试计划",
        items=list(items),
        created_at=FIXED_TS,
        updated_at=FIXED_TS,
    )


class TestSelectionProbability(unittest.TestCase):
    def test_schedule_source_always_selected(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], source="schedule",
        )
        result = analyze_plan(make_plan([item]), make_settings(), 100)
        self.assertEqual(result.days[0].expected_periods, 2.0)
        self.assertEqual(result.days[1].expected_periods, 0.0)

    def test_catalog_zero_remaining_never_selected(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=10, remaining=0,
        )
        result = analyze_plan(make_plan([item]), make_settings(), 100)
        self.assertEqual(result.days[0].expected_periods, 0.0)

    def test_catalog_half_remaining_is_about_half(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=2, remaining=1,
        )
        result = analyze_plan(make_plan([item]), make_settings(), 1000)
        # p=0.5，时长 2 节；固定种子下应接近 1.0 节。
        self.assertAlmostEqual(result.days[0].expected_periods, 1.0, delta=0.2)

    def test_zero_capacity_uses_remaining_sign(self):
        never = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=0, remaining=0,
        )
        always = make_item(
            "B", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=0, remaining=3,
        )
        never_result = analyze_plan(make_plan([never]), make_settings(), 100)
        always_result = analyze_plan(make_plan([always]), make_settings(), 100)
        self.assertEqual(never_result.days[0].expected_periods, 0.0)
        self.assertEqual(always_result.days[0].expected_periods, 2.0)

    def test_locked_and_required_are_always_selected(self):
        locked = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=10, remaining=0, locked=True,
        )
        required = make_item(
            "B", [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1], capacity=10, remaining=0, required=True,
        )
        locked_result = analyze_plan(make_plan([locked]), make_settings(), 100)
        required_result = analyze_plan(make_plan([required]), make_settings(), 100)
        self.assertEqual(locked_result.days[0].expected_periods, 2.0)
        self.assertEqual(required_result.days[0].expected_periods, 2.0)


class TestFullDay(unittest.TestCase):
    def test_all_periods_one_to_eight_is_full(self):
        item = make_item(
            "A",
            [
                TimeSlot(weekday=1, start_period=1, duration=4),
                TimeSlot(weekday=1, start_period=5, duration=4),
            ],
            weeks=[1],
            source="schedule",
        )
        result = analyze_plan(make_plan([item]), make_settings(), 50)
        self.assertEqual(result.days[0].full_day_probability, 1.0)
        self.assertLess(result.days[1].full_day_probability, 1.0)

    def test_missing_eighth_period_is_not_full(self):
        item = make_item(
            "A",
            [
                TimeSlot(weekday=1, start_period=1, duration=4),
                TimeSlot(weekday=1, start_period=5, duration=3),
            ],
            weeks=[1],
            source="schedule",
        )
        result = analyze_plan(make_plan([item]), make_settings(), 50)
        self.assertEqual(result.days[0].full_day_probability, 0.0)


class TestStressWeights(unittest.TestCase):
    def test_weight_formula_is_exact(self):
        weights = StressWeights(
            per_period=1,
            early_penalty=2,
            late_penalty=3,
            consecutive_penalty=0.5,
            campus_transfer_penalty=0,
        )
        item = make_item(
            "A",
            [
                TimeSlot(weekday=1, start_period=1, duration=2),
                TimeSlot(weekday=1, start_period=9, duration=2),
            ],
            weeks=[1],
            source="schedule",
        )
        result = analyze_plan(
            make_plan([item]), make_settings(stress_weights=weights), 50
        )
        # 4 节 + 早课 2 + 晚课 3 + 两个连续段各 (2-1) 共 1.0 = 10.0
        self.assertEqual(result.days[0].expected_stress, 10.0)

    def test_campus_transfer_penalty(self):
        weights = StressWeights(
            per_period=1,
            early_penalty=1,
            late_penalty=0,
            consecutive_penalty=0,
            campus_transfer_penalty=2,
        )
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=1)],
            weeks=[1],
            source="schedule",
            campus="西区",
        )
        result = analyze_plan(
            make_plan([first, second]), make_settings(stress_weights=weights), 50
        )
        # 2 节 + 早课 1 + 校区变化 1*2 = 5.0
        self.assertEqual(result.days[0].expected_stress, 5.0)


class TestCampusTransfer(unittest.TestCase):
    def _analyze(self, first, second, transfer=30):
        return analyze_plan(
            make_plan([first, second]),
            make_settings(campus_transfer_minutes=transfer),
            10,
        )

    def test_insufficient_gap_produces_note(self):
        # 1 节 09:00 结束，2 节 09:10 开始 → 间隔 10 分钟 < 30。
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=1)],
            weeks=[1],
            source="schedule",
            campus="西区",
        )
        result = self._analyze(first, second)
        notes = [n for n in result.notes if "换校区用时不足" in n]
        self.assertEqual(len(notes), 1)
        note = notes[0]
        self.assertIn("周一", note)
        self.assertIn("第 1 节", note)
        self.assertIn("第 2 节", note)
        self.assertIn("实际间隔 10 分钟", note)
        self.assertIn("至少需要 30 分钟", note)

    def test_sufficient_gap_produces_no_note(self):
        # 1 节 09:00 结束，3 节 10:15 开始 → 间隔 75 分钟 ≥ 30。
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=3, duration=1)],
            weeks=[1],
            source="schedule",
            campus="西区",
        )
        result = self._analyze(first, second)
        self.assertFalse(
            any("换校区用时不足" in n for n in result.notes)
        )

    def test_same_campus_produces_no_note(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        result = self._analyze(first, second)
        self.assertFalse(
            any("换校区用时不足" in n for n in result.notes)
        )

    def test_non_overlapping_weeks_produce_no_note(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            campus="东区",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=1)],
            weeks=[2],
            source="schedule",
            campus="西区",
        )
        result = self._analyze(first, second)
        self.assertFalse(
            any("换校区用时不足" in n for n in result.notes)
        )


class TestTimeWindows(unittest.TestCase):
    def _build(self):
        day_one = make_item(
            "A",
            [
                TimeSlot(weekday=1, start_period=4, duration=1),
                TimeSlot(weekday=1, start_period=5, duration=1),
                TimeSlot(weekday=1, start_period=8, duration=1),
                TimeSlot(weekday=1, start_period=9, duration=1),
                TimeSlot(weekday=1, start_period=12, duration=1),
            ],
            weeks=[1],
            source="schedule",
        )
        day_two = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
        )
        return analyze_plan(make_plan([day_one, day_two]), make_settings(), 20)

    def test_lunch_and_dinner_and_overnight(self):
        result = self._build()
        day_one = result.days[0]
        # 默认作息：4 节 11:55 结束，5 节 13:50 开始 → 115 分钟
        self.assertEqual(day_one.lunch_window_minutes, 115)
        # 8 节 17:30 结束，9 节 17:40 开始 → 10 分钟
        self.assertEqual(day_one.dinner_window_minutes, 10)
        # 12 节 21:55 结束，次日 1 节 08:15 开始 → 620 - 540 = 80 分钟
        self.assertEqual(day_one.overnight_free_minutes, 80)
        self.assertEqual(day_one.nap_sufficient_probability, 1.0)

    def test_window_none_when_one_end_missing(self):
        result = self._build()
        day_two = result.days[1]
        # 只有上午 1 节：无午休、无晚餐；次日无课：无过夜窗口
        self.assertIsNone(day_two.lunch_window_minutes)
        self.assertIsNone(day_two.dinner_window_minutes)
        self.assertIsNone(day_two.overnight_free_minutes)
        self.assertIsNone(day_two.nap_sufficient_probability)
        self.assertIsNone(result.days[6].overnight_free_minutes)

    def test_overnight_is_clamped_at_zero(self):
        # 睡眠+洗漱拉满一天，过夜窗口至少为 0。
        item = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=12, duration=1)],
            weeks=[1],
            source="schedule",
        )
        next_day = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
        )
        result = analyze_plan(
            make_plan([item, next_day]),
            make_settings(sleep_wash_minutes=1440),
            5,
        )
        self.assertEqual(result.days[0].overnight_free_minutes, 0)


class TestWeekFiltering(unittest.TestCase):
    def test_week_line_filters_by_course_weeks(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1, 2],
            source="schedule",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=1, duration=2)],
            weeks=[2, 3],
            source="schedule",
        )
        result = analyze_plan(make_plan([first, second]), make_settings(), 50)
        self.assertEqual([p.week for p in result.weeks], [1, 2, 3])
        self.assertAlmostEqual(result.weeks[0].expected_periods, 2 / 7, places=3)
        self.assertAlmostEqual(result.weeks[1].expected_periods, 4 / 7, places=3)
        self.assertAlmostEqual(result.weeks[2].expected_periods, 2 / 7, places=3)
        self.assertAlmostEqual(result.weeks[0].weekly_total_stress, 3.5, places=3)
        self.assertAlmostEqual(result.weeks[1].weekly_total_stress, 7.0, places=3)
        self.assertAlmostEqual(result.weeks[2].weekly_total_stress, 3.5, places=3)

    def test_parse_failure_counts_all_weeks_and_adds_note(self):
        item = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[],
            week_desc="外星周次",
            source="schedule",
        )
        result = analyze_plan(make_plan([item]), make_settings(), 20)
        self.assertEqual(len(result.weeks), settings.default_total_weeks)
        for point in result.weeks:
            self.assertAlmostEqual(point.expected_periods, 2 / 7, places=3)
        self.assertTrue(
            any("外星周次" in note and "全学期" in note for note in result.notes)
        )


class TestConflicts(unittest.TestCase):
    def test_overlap_in_shared_week(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1, 2],
            source="schedule",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=2)],
            weeks=[2, 3],
            source="schedule",
        )
        result = analyze_plan(make_plan([first, second]), make_settings(), 10)
        self.assertEqual(len(result.conflicts), 1)
        conflict = result.conflicts[0]
        self.assertEqual(conflict.course_a, "A/01")
        self.assertEqual(conflict.course_b, "B/01")
        self.assertEqual(conflict.weekday, 1)
        self.assertEqual(conflict.overlap_periods, [2])

    def test_no_conflict_when_weeks_disjoint(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1, 2],
            source="schedule",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[3, 4],
            source="schedule",
        )
        result = analyze_plan(make_plan([first, second]), make_settings(), 10)
        self.assertEqual(result.conflicts, [])

    def test_unparsed_weeks_treated_as_full_semester(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[],
            source="schedule",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=2)],
            weeks=[9],
            source="schedule",
        )
        result = analyze_plan(make_plan([first, second]), make_settings(), 10)
        self.assertEqual(len(result.conflicts), 1)


class TestNotesAndReproducibility(unittest.TestCase):
    def test_notes_record_missing_data(self):
        no_time = make_item("A", [], weeks=[1], source="schedule")
        no_name = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            weeks=[1],
            source="schedule",
            name="",
        )
        result = analyze_plan(make_plan([no_time, no_name]), make_settings(), 10)
        self.assertTrue(any("缺少上课时间" in note for note in result.notes))
        self.assertTrue(any("缺少课程名" in note for note in result.notes))

    def test_empty_plan_notes(self):
        result = analyze_plan(make_plan([]), make_settings(), 5)
        self.assertEqual(len(result.days), 7)
        self.assertIn("计划为空，未包含任何课程", result.notes)

    def test_fixed_seed_reproducible(self):
        schedule = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1, 2],
            source="schedule",
        )
        uncertain = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=5, duration=2)],
            weeks=[2, 3],
            capacity=3,
            remaining=2,
        )
        plan = make_plan([schedule, uncertain])
        first = analyze_plan(plan, make_settings(), 100)
        second = analyze_plan(plan, make_settings(), 100)
        self.assertEqual(
            first.model_dump(exclude={"generated_at"}),
            second.model_dump(exclude={"generated_at"}),
        )

    def test_iterations_validated(self):
        plan = make_plan([])
        for bad in (0, -1, 5001, "100"):
            with self.assertRaises(ValueError):
                analyze_plan(plan, make_settings(), bad)
        self.assertEqual(analyze_plan(plan, make_settings(), 1).iterations, 1)


class TestAnalysisApi(unittest.TestCase):
    HEADERS = {"X-Client-Id": "client-analysis-0001"}

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        self._orig_iterations = settings.plan_analysis_iterations
        settings.plan_store_dir = self._tmp.name
        settings.plan_analysis_iterations = 100
        self.addCleanup(self._restore_settings)

        app = FastAPI()
        app.add_middleware(
            SessionMiddleware, secret_key="test-secret", max_age=None
        )
        app.include_router(plans_router.router, prefix="/api")
        self.client = TestClient(app)

    def _restore_settings(self):
        settings.plan_store_dir = self._orig_store_dir
        settings.plan_analysis_iterations = self._orig_iterations

    def _create_plan_with_items(self, plan_id="plan-api"):
        item = make_item(
            "CS101",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1],
            source="schedule",
        )
        return asyncio.run(
            store.create_plan(
                self.HEADERS["X-Client-Id"], "API 计划", [item]
            )
        )

    def test_analysis_endpoint(self):
        plan = self._create_plan_with_items()
        resp = self.client.get(
            f"/api/plans/{plan.id}/analysis", headers=self.HEADERS
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual(data["plan_id"], plan.id)
        self.assertEqual(data["iterations"], 100)
        self.assertEqual(len(data["days"]), 7)
        self.assertEqual(len(data["weeks"]), 1)
        self.assertEqual(data["days"][0]["expected_periods"], 2.0)

        again = self.client.get(
            f"/api/plans/{plan.id}/analysis", headers=self.HEADERS
        ).json()["data"]
        self.assertEqual(
            {k: v for k, v in data.items() if k != "generated_at"},
            {k: v for k, v in again.items() if k != "generated_at"},
        )

    def test_analysis_missing_plan(self):
        resp = self.client.get(
            "/api/plans/missing/analysis", headers=self.HEADERS
        )
        self.assertEqual(resp.status_code, 404)


if __name__ == "__main__":
    unittest.main()
