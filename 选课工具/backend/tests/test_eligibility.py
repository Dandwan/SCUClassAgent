"""选课资格启发式测试（T10）。"""

import unittest

from models.schemas import PlanItem, PlanSettings, TimeSlot
from plans.analysis import analyze_plan
from plans.eligibility import evaluate_item
from models.schemas import Plan


def make_item(**overrides):
    base = dict(
        course_code="C1",
        seq_code="01",
        name="课程一",
        source="catalog",
        capacity=10,
        remaining=5,
        time_slots=[TimeSlot(weekday=1, start_period=1, duration=2)],
        weeks=[1, 2, 3],
    )
    base.update(overrides)
    return PlanItem(**base)


class TestRemaining(unittest.TestCase):
    def test_full_catalog_course_is_ineligible(self):
        item = make_item(remaining=0)
        selectable, reasons = evaluate_item(item, [], PlanSettings())
        self.assertFalse(selectable)
        self.assertTrue(any("课余量" in r for r in reasons))

    def test_schedule_source_ignores_zero_remaining(self):
        item = make_item(source="schedule", capacity=0, remaining=0)
        selectable, _ = evaluate_item(item, [], PlanSettings())
        self.assertTrue(selectable)


class TestMajorRestriction(unittest.TestCase):
    def test_matching_major_is_selectable(self):
        item = make_item(restriction="仅限计算机科学与技术专业学生")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="计算机科学与技术")
        )
        self.assertTrue(selectable)
        self.assertFalse(any("专业限制" in r for r in reasons))

    def test_mismatched_major_is_ineligible(self):
        item = make_item(restriction="仅限计算机科学与技术专业学生")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="数学与应用数学")
        )
        self.assertFalse(selectable)
        self.assertTrue(any("专业限制" in r for r in reasons))

    def test_missing_major_is_only_a_hint(self):
        item = make_item(restriction="仅限计算机科学与技术专业学生")
        selectable, reasons = evaluate_item(item, [], PlanSettings(my_major=""))
        self.assertTrue(selectable)
        self.assertTrue(any("未设置专业" in r for r in reasons))

    def test_capacity_wording_is_not_major_restriction(self):
        item = make_item(restriction="限选30人")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="数学与应用数学")
        )
        self.assertTrue(selectable)
        self.assertTrue(any("限制说明" in r for r in reasons))


class TestGradeHint(unittest.TestCase):
    def test_grade_mismatch_is_only_a_hint(self):
        item = make_item(restriction="仅限2024级学生")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_grade="2023")
        )
        self.assertTrue(selectable)
        self.assertTrue(any("年级限制提示" in r for r in reasons))

    def test_missing_grade_reports_unchecked(self):
        item = make_item(restriction="仅限2024级学生")
        selectable, reasons = evaluate_item(item, [], PlanSettings(my_grade=""))
        self.assertTrue(selectable)
        self.assertTrue(any("未设置年级" in r for r in reasons))


class TestConflict(unittest.TestCase):
    def test_overlapping_slots_are_ineligible(self):
        first = make_item(course_code="A", time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)])
        second = make_item(course_code="B", time_slots=[TimeSlot(weekday=2, start_period=4, duration=2)])
        selectable, reasons = evaluate_item(second, [first, second], PlanSettings())
        self.assertFalse(selectable)
        self.assertTrue(any("时间冲突" in r for r in reasons))

    def test_non_overlapping_weeks_do_not_conflict(self):
        first = make_item(course_code="A", weeks=[1, 2], time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)])
        second = make_item(course_code="B", weeks=[3, 4], time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)])
        selectable, _ = evaluate_item(second, [first, second], PlanSettings())
        self.assertTrue(selectable)


class TestForceAnalysis(unittest.TestCase):
    def test_forced_ineligible_uses_probability_one(self):
        item = make_item(remaining=0, forced=True)
        plan = Plan(id="p", name="p", items=[item], created_at="", updated_at="")
        analysis = analyze_plan(plan, PlanSettings(), iterations=50)
        self.assertEqual(len(analysis.items), 1)
        self.assertEqual(analysis.items[0].probability, 1.0)
        self.assertTrue(analysis.items[0].forced)
        self.assertGreater(sum(d.expected_periods for d in analysis.days), 0)

    def test_unforced_ineligible_uses_probability_zero(self):
        item = make_item(remaining=0, forced=False)
        plan = Plan(id="p", name="p", items=[item], created_at="", updated_at="")
        analysis = analyze_plan(plan, PlanSettings(), iterations=50)
        self.assertEqual(analysis.items[0].probability, 0.0)
        self.assertEqual(sum(d.expected_periods for d in analysis.days), 0)


if __name__ == "__main__":
    unittest.main()
