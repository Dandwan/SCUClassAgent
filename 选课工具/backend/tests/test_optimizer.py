"""通用优化器测试（T2）：硬约束、偏好打分、确定性与无解。"""

import unittest

from models.schemas import OptimizeConstraints, PlanItem, TimeSlot
from plans.optimizer import find_conflicts, optimize


def make_item(
    code,
    slots,
    *,
    credit=1.0,
    weeks=None,
    name=None,
    category="",
    category2="",
    capacity=0,
    remaining=0,
):
    return PlanItem(
        course_code=code,
        seq_code="01",
        name=code if name is None else name,
        time_slots=list(slots),
        weeks=list(weeks or []),
        credit=credit,
        course_category=category,
        course_category2=category2,
        capacity=capacity,
        remaining=remaining,
        source="catalog",
    )


def ids(items):
    return [f"{item.course_code}/{item.seq_code}" for item in items]


class TestHardConstraints(unittest.TestCase):
    def test_forbidden_periods_prune(self):
        morning = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=2)]
        )
        afternoon = make_item(
            "B", [TimeSlot(weekday=1, start_period=5, duration=2)]
        )
        result = optimize(
            [morning, afternoon],
            OptimizeConstraints(forbidden_periods={1: [1, 2]}),
        )
        self.assertEqual(ids(result.selected), ["B/01"])
        self.assertTrue(result.feasible)
        self.assertTrue(any("剪枝" in note for note in result.notes))

    def test_max_early_zero_excludes_early(self):
        early = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=1)]
        )
        afternoon = make_item(
            "B", [TimeSlot(weekday=1, start_period=5, duration=1)]
        )
        result = optimize([early, afternoon], OptimizeConstraints(max_early=0))
        self.assertEqual(ids(result.selected), ["B/01"])

    def test_max_late_zero_excludes_evening(self):
        evening = make_item(
            "A", [TimeSlot(weekday=1, start_period=9, duration=2)]
        )
        afternoon = make_item(
            "B", [TimeSlot(weekday=1, start_period=5, duration=2)]
        )
        result = optimize([evening, afternoon], OptimizeConstraints(max_late=0))
        self.assertEqual(ids(result.selected), ["B/01"])

    def test_max_credit_limits_selection(self):
        first = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            credit=3.0,
            category="通识",
        )
        second = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=5, duration=1)],
            credit=3.0,
        )
        result = optimize(
            [first, second],
            OptimizeConstraints(
                max_credit=3.0, preferred_categories=["通识"]
            ),
        )
        self.assertEqual(ids(result.selected), ["A/01"])
        self.assertAlmostEqual(result.metrics.total_credit, 3.0)

    def test_conflict_keeps_higher_scored(self):
        preferred = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=2)],
            category="通识",
        )
        overlapping = make_item(
            "B",
            [TimeSlot(weekday=1, start_period=2, duration=2)],
        )
        result = optimize(
            [preferred, overlapping],
            OptimizeConstraints(preferred_categories=["通识"]),
        )
        self.assertEqual(ids(result.selected), ["A/01"])
        self.assertEqual(len(find_conflicts([preferred, overlapping])), 1)

    def test_duplicate_course_code_takes_one(self):
        first = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=1)]
        )
        second = first.model_copy(
            update={
                "seq_code": "02",
                "time_slots": [TimeSlot(weekday=2, start_period=1, duration=1)],
            }
        )
        result = optimize([first, second], OptimizeConstraints())
        self.assertEqual(len(result.selected), 1)


class TestFeasibility(unittest.TestCase):
    def test_min_credit_infeasible_reports(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=1)], credit=1.0
        )
        result = optimize([item], OptimizeConstraints(min_credit=5.0))
        self.assertFalse(result.feasible)
        self.assertTrue(any("低于下限" in note for note in result.notes))

    def test_min_credit_feasible(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=1)], credit=3.0
        )
        result = optimize([item], OptimizeConstraints(min_credit=3.0))
        self.assertTrue(result.feasible)

    def test_min_greater_than_max_infeasible(self):
        item = make_item(
            "A", [TimeSlot(weekday=1, start_period=1, duration=1)]
        )
        result = optimize(
            [item],
            OptimizeConstraints(min_credit=4.0, max_credit=2.0),
        )
        self.assertFalse(result.feasible)
        self.assertEqual(result.selected, [])

    def test_no_candidates(self):
        result = optimize([], OptimizeConstraints())
        self.assertTrue(result.feasible)
        self.assertEqual(result.selected, [])
        self.assertIn("没有候选课程", result.notes)


class TestScoring(unittest.TestCase):
    def test_keyword_preference_ranks_higher(self):
        interesting = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            name="人工智能导论",
        )
        plain = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=1, duration=1)],
            name="大学物理",
        )
        result = optimize(
            [plain, interesting],
            OptimizeConstraints(preferred_keywords=["人工智能"], max_credit=1.0),
        )
        self.assertEqual(ids(result.selected), ["A/01"])
        self.assertGreater(result.score, 0.0)

    def test_popularity_proxy_ranks_higher(self):
        # 需求占比更高（剩余更少）的课程得分更高。
        popular = make_item(
            "A",
            [TimeSlot(weekday=1, start_period=1, duration=1)],
            capacity=100,
            remaining=10,
        )
        quiet = make_item(
            "B",
            [TimeSlot(weekday=2, start_period=1, duration=1)],
            capacity=100,
            remaining=90,
        )
        result = optimize(
            [quiet, popular],
            OptimizeConstraints(max_credit=1.0),
        )
        self.assertEqual(ids(result.selected), ["A/01"])

    def test_deterministic_output(self):
        candidates = [
            make_item(
                "B", [TimeSlot(weekday=2, start_period=1, duration=1)],
                category="通识",
            ),
            make_item(
                "A", [TimeSlot(weekday=1, start_period=5, duration=1)],
            ),
        ]
        constraints = OptimizeConstraints(preferred_categories=["通识"])
        first = optimize(candidates, constraints)
        second = optimize(candidates, constraints)
        self.assertEqual(ids(first.selected), ids(second.selected))
        self.assertEqual(first.score, second.score)
        self.assertEqual(
            first.model_dump(exclude={"metrics"}),
            second.model_dump(exclude={"metrics"}),
        )

    def test_notes_always_state_non_optimal(self):
        result = optimize([], OptimizeConstraints())
        self.assertTrue(any("不保证全局最优" in note for note in result.notes))


if __name__ == "__main__":
    unittest.main()
