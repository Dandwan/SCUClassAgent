"""派生指标测试（T1）：逐日占用、早/晚课、周次过滤与汇总。"""

import unittest

from models.schemas import PlanItem, TimeSlot
from plans.metrics import compute_metrics


def make_item(code, slots, *, weeks=None, credit=0.0, name=None):
    return PlanItem(
        course_code=code,
        seq_code="01",
        name=code if name is None else name,
        time_slots=list(slots),
        weeks=list(weeks or []),
        credit=credit,
    )


class TestEmptyPlan(unittest.TestCase):
    def test_empty_plan_all_days_free(self):
        metrics = compute_metrics([])
        self.assertEqual(len(metrics.days), 7)
        self.assertEqual(metrics.free_weekdays, [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(metrics.evening_free_weekdays, [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(metrics.total_early, 0)
        self.assertEqual(metrics.total_late, 0)
        self.assertEqual(metrics.total_credit, 0.0)
        for day in metrics.days:
            self.assertEqual(day.occupied_periods, [])
            self.assertIsNone(day.earliest_period)
            self.assertIsNone(day.latest_period)
            self.assertTrue(day.evening_free)
            self.assertTrue(day.free_day)


class TestEarlyAndLate(unittest.TestCase):
    def test_early_periods_counted(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)]
        )
        day = compute_metrics([item]).days[0]
        self.assertEqual(day.occupied_periods, [1, 2])
        self.assertEqual(day.early_count, 2)
        self.assertEqual(day.late_count, 0)
        self.assertEqual(day.earliest_period, 1)
        self.assertEqual(day.latest_period, 2)
        self.assertTrue(day.evening_free)
        self.assertFalse(day.free_day)
        metrics = compute_metrics([item])
        self.assertEqual(metrics.total_early, 2)
        self.assertNotIn(1, metrics.free_weekdays)
        self.assertIn(1, metrics.evening_free_weekdays)

    def test_evening_periods_counted(self):
        item = make_item(
            "A", [TimeSlot(weekday=2, start_period=9, duration=4)]
        )
        metrics = compute_metrics([item])
        day = metrics.days[1]
        self.assertEqual(day.occupied_periods, [9, 10, 11, 12])
        self.assertEqual(day.late_count, 4)
        self.assertEqual(day.early_count, 0)
        self.assertFalse(day.evening_free)
        self.assertNotIn(2, metrics.evening_free_weekdays)
        self.assertEqual(metrics.total_late, 4)

    def test_mixed_day_bounds(self):
        item = make_item(
            "A",
            [
                TimeSlot(weekday=3, start_period=1, duration=1),
                TimeSlot(weekday=3, start_period=5, duration=1),
                TimeSlot(weekday=3, start_period=9, duration=1),
            ],
        )
        day = compute_metrics([item]).days[2]
        self.assertEqual(day.occupied_periods, [1, 5, 9])
        self.assertEqual(day.earliest_period, 1)
        self.assertEqual(day.latest_period, 9)
        self.assertEqual(day.early_count, 1)
        self.assertEqual(day.late_count, 1)
        self.assertFalse(day.evening_free)


class TestWeekFiltering(unittest.TestCase):
    def test_week_filter_selects_active_courses(self):
        item = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[1, 2],
            credit=3.0,
        )
        week_one = compute_metrics([item], week=1)
        self.assertEqual(week_one.days[0].occupied_periods, [1, 2])
        self.assertEqual(week_one.total_credit, 3.0)

        week_three = compute_metrics([item], week=3)
        self.assertEqual(week_three.days[0].occupied_periods, [])
        self.assertEqual(week_three.total_credit, 0.0)

    def test_unparsed_weeks_count_in_all_weeks(self):
        item = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            weeks=[],
            credit=2.0,
        )
        for week in (1, 5, 16):
            metrics = compute_metrics([item], week=week)
            self.assertEqual(metrics.days[0].occupied_periods, [1, 2])
            self.assertEqual(metrics.total_credit, 2.0)


class TestAggregation(unittest.TestCase):
    def test_total_credit_and_multiple_courses(self):
        first = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)], credit=3.0
        )
        second = make_item(
            "B", [TimeSlot(weekday=4, start_period=5, duration=2)], credit=1.5
        )
        metrics = compute_metrics([first, second])
        self.assertAlmostEqual(metrics.total_credit, 4.5)
        self.assertEqual(metrics.total_early, 2)
        self.assertEqual(metrics.free_weekdays, [2, 3, 5, 6, 7])

    def test_overlapping_slots_do_not_double_count_periods(self):
        first = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)]
        )
        second = make_item(
            "B", [TimeSlot(weekday=1, start_period=2, duration=2)]
        )
        day = compute_metrics([first, second]).days[0]
        self.assertEqual(day.occupied_periods, [1, 2, 3])
        self.assertEqual(day.early_count, 2)


if __name__ == "__main__":
    unittest.main()
