"""周次解析测试（T1）。"""

import unittest

from config import settings
from models.schemas import PlanItem
from plans.weeks import max_week, parse_weeks


class TestParseWeeks(unittest.TestCase):
    def test_simple_range(self):
        self.assertEqual(
            parse_weeks("1-16周"), (list(range(1, 17)), True)
        )

    def test_comma_ranges(self):
        weeks, ok = parse_weeks("1-8,10-16周")
        self.assertTrue(ok)
        self.assertEqual(weeks, list(range(1, 9)) + list(range(10, 17)))

    def test_leading_di(self):
        self.assertEqual(parse_weeks("第1-16周"), (list(range(1, 17)), True))

    def test_single_and_ranges(self):
        weeks, ok = parse_weeks("1,3,5-9周")
        self.assertTrue(ok)
        self.assertEqual(weeks, [1, 3, 5, 6, 7, 8, 9])

    def test_fullwidth(self):
        weeks, ok = parse_weeks("１，３，５－９周")
        self.assertTrue(ok)
        self.assertEqual(weeks, [1, 3, 5, 6, 7, 8, 9])

    def test_odd_week(self):
        weeks, ok = parse_weeks("1-9单周")
        self.assertTrue(ok)
        self.assertEqual(weeks, [1, 3, 5, 7, 9])

    def test_even_week(self):
        weeks, ok = parse_weeks("2-16双周")
        self.assertTrue(ok)
        self.assertEqual(weeks, [2, 4, 6, 8, 10, 12, 14, 16])

    def test_parenthesized_parity(self):
        self.assertEqual(
            parse_weeks("1-9周(单)"), ([1, 3, 5, 7, 9], True)
        )
        self.assertEqual(
            parse_weeks("2-10周（双）"), ([2, 4, 6, 8, 10], True)
        )

    def test_no_week_character(self):
        weeks, ok = parse_weeks("1-8,10-16")
        self.assertTrue(ok)
        self.assertEqual(weeks, list(range(1, 9)) + list(range(10, 17)))

    def test_empty(self):
        self.assertEqual(parse_weeks(""), ([], False))
        self.assertEqual(parse_weeks("   "), ([], False))

    def test_garbage(self):
        self.assertEqual(parse_weeks("每周"), ([], False))
        self.assertEqual(parse_weeks("abc"), ([], False))

    def test_reversed_range(self):
        self.assertEqual(parse_weeks("16-1周"), ([], False))

    def test_parity_conflict(self):
        # 单/双同时出现，语义无法确定
        self.assertEqual(parse_weeks("1-16单双周"), ([], False))

    def test_out_of_range(self):
        self.assertEqual(parse_weeks("0-16周"), ([], False))
        self.assertEqual(parse_weeks("1-99周"), ([], False))


class TestMaxWeek(unittest.TestCase):
    def test_max_from_items(self):
        items = [
            PlanItem(course_code="A", weeks=[1, 2, 3]),
            PlanItem(course_code="B", weeks=[5, 16]),
        ]
        self.assertEqual(max_week(items), 16)

    def test_fallback_default_total_weeks(self):
        items = [PlanItem(course_code="A"), PlanItem(course_code="B", weeks=[])]
        self.assertEqual(max_week(items), settings.default_total_weeks)

    def test_supports_dicts(self):
        self.assertEqual(max_week([{"weeks": [1, 7]}]), 7)


if __name__ == "__main__":
    unittest.main()
