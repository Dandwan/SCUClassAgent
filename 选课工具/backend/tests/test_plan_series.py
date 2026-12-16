"""计划周序列模块与端点测试（任务 010 s4）。"""

import asyncio
import math
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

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
from plans.analysis import _stress, analyze_plan
from plans.series import build_plan_series
from routers import plans as plans_router

FIXED_TS = "2026-01-01T00:00:00+00:00"
HEADERS = {"X-Client-Id": "client-series-0001"}


def make_settings(**overrides):
    kwargs = {
        "periods": [PeriodTime(**p) for p in settings.default_period_times],
        "stress_weights": StressWeights(),
    }
    kwargs.update(overrides)
    return PlanSettings(**kwargs)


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
):
    return PlanItem(
        course_code=code,
        seq_code="01",
        name=code,
        time_slots=list(slots),
        weeks=list(weeks or []),
        week_desc=week_desc,
        source=source,
        capacity=capacity,
        remaining=remaining,
        campus=campus,
    )


def make_plan(items, plan_id="plan-series"):
    return Plan(
        id=plan_id,
        name="序列计划",
        items=list(items),
        created_at=FIXED_TS,
        updated_at=FIXED_TS,
    )


def find_series(result, day, period, metric):
    for item in result.series:
        if item.day == day and item.period == period and item.metric == metric:
            return item
    raise AssertionError(f"未找到序列 {day}/{period}/{metric}")


def one_day_periods(start, duration, weekday=1):
    return TimeSlot(weekday=weekday, start_period=start, duration=duration)


class TestDayPeriodMetric(unittest.TestCase):
    def test_single_day_metrics(self):
        item = make_item(
            "A",
            [one_day_periods(1, 2)],
            weeks=[1, 2],
            source="schedule",
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["1"],
            periods=["all"],
            metrics=["periods", "stress", "full_probability"],
        )
        self.assertEqual(result.weeks, [1, 2])
        self.assertEqual(
            find_series(result, "1", "all", "periods").values, [2.0, 2.0]
        )
        # 2 节 + 早课 1 + 连续段 0.5 = 3.5（与分析引擎 _stress 一致）。
        self.assertEqual(
            find_series(result, "1", "all", "stress").values, [3.5, 3.5]
        )
        # 只有 1-2 节有课，1-8 节未全占。
        self.assertEqual(
            find_series(result, "1", "all", "full_probability").values,
            [0.0, 0.0],
        )

    def test_period_windows(self):
        item = make_item(
            "A",
            [one_day_periods(9, 2)],
            weeks=[1],
            source="schedule",
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["1"],
            periods=["all", "morning", "afternoon", "evening"],
            metrics=["periods", "stress"],
        )
        self.assertEqual(
            find_series(result, "1", "all", "periods").values, [2.0]
        )
        self.assertEqual(
            find_series(result, "1", "morning", "periods").values, [0.0]
        )
        self.assertEqual(
            find_series(result, "1", "afternoon", "periods").values, [0.0]
        )
        self.assertEqual(
            find_series(result, "1", "evening", "periods").values, [2.0]
        )
        # 晚上窗口：2 节 + 晚课 1 + 连续段 0.5 = 3.5。
        self.assertEqual(
            find_series(result, "1", "evening", "stress").values, [3.5]
        )
        self.assertEqual(
            find_series(result, "1", "morning", "stress").values, [0.0]
        )

    def test_full_probability_product(self):
        full_day = make_item(
            "A",
            [one_day_periods(1, 4), one_day_periods(5, 4)],
            weeks=[1],
            source="schedule",
        )
        result = build_plan_series(
            make_plan([full_day]),
            make_settings(),
            days=["1"],
            periods=["all", "morning", "afternoon", "evening"],
            metrics=["full_probability"],
        )
        self.assertEqual(
            find_series(result, "1", "all", "full_probability").values, [1.0]
        )
        self.assertEqual(
            find_series(result, "1", "morning", "full_probability").values,
            [1.0],
        )
        self.assertEqual(
            find_series(result, "1", "afternoon", "full_probability").values,
            [1.0],
        )
        self.assertEqual(
            find_series(result, "1", "evening", "full_probability").values,
            [0.0],
        )

    def test_day_all_is_average_of_days(self):
        item = make_item(
            "A",
            [one_day_periods(1, 2)],
            weeks=[1],
            source="schedule",
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["all", "1", "2"],
            periods=["all"],
            metrics=["periods", "stress"],
        )
        day_one = find_series(result, "1", "all", "periods").values[0]
        day_two = find_series(result, "2", "all", "periods").values[0]
        day_all = find_series(result, "all", "all", "periods").values[0]
        self.assertEqual(day_two, 0.0)
        self.assertAlmostEqual(day_all, (day_one + day_two) / 7, places=4)
        self.assertAlmostEqual(day_all, 2 / 7, places=4)


class TestWeeks(unittest.TestCase):
    def test_week_filtering(self):
        monday = make_item(
            "A", [one_day_periods(1, 2, weekday=1)], weeks=[1, 2],
            source="schedule",
        )
        tuesday = make_item(
            "B", [one_day_periods(1, 2, weekday=2)], weeks=[2, 3],
            source="schedule",
        )
        result = build_plan_series(
            make_plan([monday, tuesday]),
            make_settings(),
            days=["all", "1", "2"],
            periods=["all"],
            metrics=["periods"],
        )
        self.assertEqual(result.weeks, [1, 2, 3])
        self.assertEqual(
            find_series(result, "1", "all", "periods").values, [2.0, 2.0, 0.0]
        )
        self.assertEqual(
            find_series(result, "2", "all", "periods").values, [0.0, 2.0, 2.0]
        )
        self.assertEqual(
            find_series(result, "all", "all", "periods").values,
            [round(2 / 7, 4), round(4 / 7, 4), round(2 / 7, 4)],
        )

    def test_unparsed_weeks_count_for_all_weeks(self):
        item = make_item(
            "A", [one_day_periods(1, 2)], weeks=[], week_desc="外星周次",
            source="schedule",
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["1"],
            periods=["all"],
            metrics=["periods"],
        )
        expected_weeks = list(range(1, settings.default_total_weeks + 1))
        self.assertEqual(result.weeks, expected_weeks)
        self.assertEqual(
            find_series(result, "1", "all", "periods").values,
            [2.0] * len(expected_weeks),
        )


class TestEmptyAndDefaults(unittest.TestCase):
    def test_empty_plan_is_all_zero(self):
        result = build_plan_series(make_plan([]), make_settings())
        self.assertEqual(
            result.weeks, list(range(1, settings.default_total_weeks + 1))
        )
        # 缺省返回全部 8×4×3 组合。
        self.assertEqual(len(result.series), 8 * 4 * 3)
        for series in result.series:
            self.assertEqual(len(series.values), len(result.weeks))
            self.assertTrue(all(value == 0.0 for value in series.values))

    def test_empty_periods_setting(self):
        # 序列只依赖节次编号与权重，作息为空也应正常（不抛错）。
        item = make_item(
            "A", [one_day_periods(1, 2)], weeks=[1], source="schedule"
        )
        result = build_plan_series(
            make_plan([item]),
            PlanSettings(periods=[]),
            days=["1"],
            periods=["all"],
            metrics=["periods", "stress"],
        )
        self.assertEqual(
            find_series(result, "1", "all", "periods").values, [2.0]
        )
        self.assertEqual(
            find_series(result, "1", "all", "stress").values, [3.5]
        )

    def test_default_series_order(self):
        result = build_plan_series(make_plan([]), make_settings())
        first = result.series[0]
        self.assertEqual(
            (first.day, first.period, first.metric),
            ("all", "all", "stress"),
        )

    def test_invalid_dimension_raises(self):
        with self.assertRaises(ValueError):
            build_plan_series(make_plan([]), make_settings(), metrics=["bogus"])
        with self.assertRaises(ValueError):
            build_plan_series(make_plan([]), make_settings(), days=["8"])


class TestStressConsistency(unittest.TestCase):
    def test_stress_matches_analysis_formula(self):
        item = make_item(
            "A", [one_day_periods(1, 2)], weeks=[1], source="schedule"
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["1"],
            periods=["all"],
            metrics=["stress"],
        )
        expected = _stress({1: "", 2: ""}, StressWeights())[1]
        self.assertEqual(
            find_series(result, "1", "all", "stress").values, [expected]
        )

    def test_day_all_matches_analysis_weeks(self):
        # 课表来源（p=1）下，需为确定性结果，可与分析引擎周次折线逐点对齐。
        def build_items():
            return [
                make_item(
                    "A", [one_day_periods(1, 2, weekday=1)],
                    weeks=[1, 2], source="schedule",
                ),
                make_item(
                    "B", [one_day_periods(9, 2, weekday=3)],
                    weeks=[2, 3], source="schedule",
                ),
            ]

        settings_obj = make_settings()
        analysis = analyze_plan(make_plan(build_items()), settings_obj, 10)
        result = build_plan_series(
            make_plan(build_items()),
            settings_obj,
            days=["all"],
            periods=["all"],
            metrics=["periods", "stress"],
        )
        self.assertEqual(
            find_series(result, "all", "all", "periods").values,
            [point.expected_periods for point in analysis.weeks],
        )
        self.assertEqual(
            find_series(result, "all", "all", "stress").values,
            [point.daily_avg_stress for point in analysis.weeks],
        )

    def test_campus_transfer_penalty(self):
        first = make_item(
            "A", [one_day_periods(1, 1)], weeks=[1],
            source="schedule", campus="东区",
        )
        second = make_item(
            "B", [one_day_periods(2, 1)], weeks=[1],
            source="schedule", campus="西区",
        )
        result = build_plan_series(
            make_plan([first, second]),
            make_settings(),
            days=["1"],
            periods=["all"],
            metrics=["stress"],
        )
        expected = _stress({1: "东区", 2: "西区"}, StressWeights())[1]
        self.assertEqual(
            find_series(result, "1", "all", "stress").values, [expected]
        )

    def test_uncertain_course_expected_values(self):
        # capacity=2, remaining=1 → p=0.5，2 节连上。
        item = make_item(
            "A", [one_day_periods(1, 2)], weeks=[1],
            capacity=2, remaining=1,
        )
        result = build_plan_series(
            make_plan([item]),
            make_settings(),
            days=["1"],
            periods=["all"],
            metrics=["periods", "stress"],
        )
        # 期望节次 = 0.5 + 0.5 = 1.0。
        self.assertEqual(
            find_series(result, "1", "all", "periods").values, [1.0]
        )
        # 期望压力 = 1（节次）+ 0.5（早课）+ 0.25（连续 0.5×0.5）= 1.75。
        self.assertEqual(
            find_series(result, "1", "all", "stress").values, [1.75]
        )


class TestDeterminismAndFiniteness(unittest.TestCase):
    def _plan(self):
        return make_plan(
            [
                make_item(
                    "A", [one_day_periods(1, 2)], weeks=[1, 2],
                    source="schedule", campus="东区",
                ),
                make_item(
                    "B", [one_day_periods(9, 2, weekday=3)], weeks=[2, 3],
                    capacity=5, remaining=2, campus="西区",
                ),
            ]
        )

    def test_repeated_calls_are_identical(self):
        settings_obj = make_settings()
        first = build_plan_series(self._plan(), settings_obj)
        second = build_plan_series(self._plan(), settings_obj)
        self.assertEqual(first.model_dump(), second.model_dump())

    def test_values_are_finite(self):
        result = build_plan_series(self._plan(), make_settings())
        for series in result.series:
            for value in series.values:
                self.assertTrue(math.isfinite(value), value)
                self.assertFalse(math.isnan(value), value)


class TestSeriesApi(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._orig_store_dir = settings.plan_store_dir
        settings.plan_store_dir = self._tmp.name
        self.addCleanup(
            lambda: setattr(settings, "plan_store_dir", self._orig_store_dir)
        )

        self._login = patch(
            "routers.plans.is_logged_in", new=AsyncMock(return_value=True)
        )
        self._login.start()
        self.addCleanup(self._login.stop)

        app = FastAPI()
        app.add_middleware(
            SessionMiddleware, secret_key="test-secret", max_age=None
        )
        app.include_router(plans_router.router, prefix="/api")
        self.client = TestClient(app)

    def _create_plan(self):
        item = make_item(
            "CS101", [one_day_periods(1, 2)], weeks=[1, 2],
            source="schedule",
        )
        return asyncio.run(
            store.create_plan(HEADERS["X-Client-Id"], "序列计划", [item])
        )

    def test_series_endpoint(self):
        plan = self._create_plan()
        resp = self.client.get(
            f"/api/plans/{plan.id}/series", headers=HEADERS
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual(data["plan_id"], plan.id)
        self.assertEqual(data["weeks"], [1, 2])
        self.assertEqual(len(data["series"]), 8 * 4 * 3)

    def test_series_filtered_query(self):
        plan = self._create_plan()
        resp = self.client.get(
            f"/api/plans/{plan.id}/series",
            params={"day": "1", "period": "morning", "metric": "periods"},
            headers=HEADERS,
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        series = resp.json()["data"]["series"]
        self.assertEqual(len(series), 1)
        self.assertEqual(series[0]["day"], "1")
        self.assertEqual(series[0]["period"], "morning")
        self.assertEqual(series[0]["metric"], "periods")
        self.assertEqual(series[0]["values"], [2.0, 2.0])

    def test_series_requires_login(self):
        plan = self._create_plan()
        with patch(
            "routers.plans.is_logged_in", new=AsyncMock(return_value=False)
        ):
            resp = self.client.get(
                f"/api/plans/{plan.id}/series", headers=HEADERS
            )
        self.assertEqual(resp.status_code, 401)

    def test_series_missing_plan(self):
        resp = self.client.get("/api/plans/missing/series", headers=HEADERS)
        self.assertEqual(resp.status_code, 404)

    def test_series_invalid_metric(self):
        plan = self._create_plan()
        resp = self.client.get(
            f"/api/plans/{plan.id}/series",
            params={"metric": "bogus"},
            headers=HEADERS,
        )
        self.assertEqual(resp.status_code, 400)

    def test_series_does_not_write_plan(self):
        plan = self._create_plan()
        before = asyncio.run(
            store.get_plan(HEADERS["X-Client-Id"], plan.id)
        )
        self.client.get(f"/api/plans/{plan.id}/series", headers=HEADERS)
        after = asyncio.run(
            store.get_plan(HEADERS["X-Client-Id"], plan.id)
        )
        self.assertEqual(before.model_dump(), after.model_dump())


if __name__ == "__main__":
    unittest.main()
