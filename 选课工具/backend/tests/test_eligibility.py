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

    def test_mismatched_major_is_only_a_hint(self):
        item = make_item(restriction="仅限计算机科学与技术专业学生")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="数学与应用数学")
        )
        self.assertTrue(selectable)
        self.assertTrue(any("专业限制提示" in r for r in reasons))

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


class TestSoftHints(unittest.TestCase):
    """软提示只解释偏好，不改变 selectable。"""

    def test_campus_mismatch_is_a_hint(self):
        item = make_item(campus="望江校区")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(campus="江安校区")
        )
        self.assertTrue(selectable)
        self.assertTrue(any("校区提示" in r for r in reasons))

    def test_same_campus_matches_preferred_hint(self):
        item = make_item(campus="江安校区")
        selectable, reasons = evaluate_item(
            item,
            [],
            PlanSettings(campus="江安校区", preferred_tags=["本校区"]),
        )
        self.assertTrue(selectable)
        self.assertTrue(any("符合希望：本校区" in r for r in reasons))

    def test_missing_campus_does_not_fabricate_hint(self):
        item = make_item(campus="江安校区")
        selectable, reasons = evaluate_item(item, [], PlanSettings(campus=""))
        self.assertTrue(selectable)
        self.assertFalse(any("校区" in r for r in reasons))

    def test_avoid_early_class_uses_periods_one_to_two(self):
        item = make_item(time_slots=[TimeSlot(weekday=1, start_period=2, duration=2)])
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(avoid_tags=["早八"])
        )
        self.assertTrue(selectable)
        self.assertTrue(any("早八" in r for r in reasons))

    def test_avoid_evening_class_uses_periods_nine_to_twelve(self):
        item = make_item(time_slots=[TimeSlot(weekday=3, start_period=11, duration=2)])
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(avoid_tags=["晚课"])
        )
        self.assertTrue(selectable)
        self.assertTrue(any("晚课" in r for r in reasons))

    def test_required_course_name_matches_name_and_category(self):
        item = make_item(name="大学英语（综合）")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(required_courses=["英语", "体育"])
        )
        self.assertTrue(selectable)
        self.assertTrue(any("命中必选课程：英语" in r for r in reasons))
        self.assertFalse(any("体育" in r for r in reasons))

    def test_interest_direction_matches_department_or_category(self):
        item = make_item(course_category="人工智能")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(interest_directions=["人工智能"])
        )
        self.assertTrue(selectable)
        self.assertTrue(any("命中兴趣方向：人工智能" in r for r in reasons))

    def test_undeterminable_avoid_tag_does_not_fabricate(self):
        item = make_item(name="普通课程", course_category="通识")
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(avoid_tags=["给分低", "作业多"])
        )
        self.assertTrue(selectable)
        self.assertFalse(any("规避偏好" in r for r in reasons))

    def test_hints_are_deduplicated_and_ordered(self):
        item = make_item(name="水课导论", course_category="水课")
        selectable, reasons = evaluate_item(
            item,
            [],
            PlanSettings(
                required_courses=["水课", "水课"],
                preferred_tags=["水课", "水课"],
                interest_directions=["水课"],
            ),
        )
        self.assertTrue(selectable)
        self.assertEqual(reasons.count("符合希望：水课"), 1)
        self.assertEqual(reasons.count("命中必选课程：水课"), 1)
        self.assertEqual(reasons.count("命中兴趣方向：水课"), 1)
        self.assertLess(
            reasons.index("命中必选课程：水课"),
            reasons.index("符合希望：水课"),
        )


class TestHardFactsOnly(unittest.TestCase):
    """只有余量与时间冲突会让 selectable=false。"""

    def test_major_mismatch_does_not_block_when_hard_facts_pass(self):
        item = make_item(
            restriction="仅限计算机科学与技术专业学生",
            remaining=5,
        )
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="数学与应用数学")
        )
        self.assertTrue(selectable)
        self.assertTrue(any("专业限制提示" in r for r in reasons))

    def test_remaining_is_still_hard(self):
        item = make_item(restriction="仅限计算机科学与技术专业", remaining=0)
        selectable, reasons = evaluate_item(
            item, [], PlanSettings(my_major="数学与应用数学")
        )
        self.assertFalse(selectable)
        self.assertTrue(any("课余量" in r for r in reasons))
        self.assertTrue(any("专业限制提示" in r for r in reasons))

    def test_conflict_is_still_hard(self):
        first = make_item(
            course_code="A",
            time_slots=[TimeSlot(weekday=2, start_period=3, duration=2)],
        )
        second = make_item(
            course_code="B",
            time_slots=[TimeSlot(weekday=2, start_period=4, duration=2)],
        )
        selectable, reasons = evaluate_item(
            second, [first, second], PlanSettings()
        )
        self.assertFalse(selectable)
        self.assertTrue(any("时间冲突" in r for r in reasons))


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
