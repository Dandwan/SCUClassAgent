"""评价数据归一化测试（任务 010 s7）。

覆盖从 `teacher-rating/scripts/build_profiles.py` 移植的规则：课名变体、
教师串拆分（中英混排、`*`、`等`）、姓名归一化与教务院系映射。
"""

import unittest

from ratings.normalize import (
    CACHE_DEPT_TO_STD,
    norm_course_name,
    normalize_name,
    split_teachers,
)


class TestNormCourseName(unittest.TestCase):
    def test_fullwidth_and_spaces(self):
        self.assertEqual(
            norm_course_name("微积分（Ⅰ）-2"), norm_course_name("微积分 (I)-2")
        )
        self.assertEqual(norm_course_name("大学 英语 （1）"), "大学英语(1)")

    def test_roman_numerals_in_parentheses(self):
        self.assertEqual(norm_course_name("微积分（Ⅰ）"), "微积分(1)")
        self.assertEqual(norm_course_name("高等数学(II)"), "高等数学(2)")
        self.assertEqual(norm_course_name("物理(Ⅲ)"), "物理(3)")

    def test_hyphen_variants(self):
        expected = "大学英语-2"
        self.assertEqual(norm_course_name("大学英语－2"), expected)
        self.assertEqual(norm_course_name("大学英语—2"), expected)
        self.assertEqual(norm_course_name("大学英语–2"), expected)

    def test_keeps_parenthesis_content(self):
        self.assertEqual(
            norm_course_name("大学英语（阅读与翻译）-2"),
            "大学英语(阅读与翻译)-2",
        )

    def test_non_roman_parentheses_untouched(self):
        self.assertEqual(norm_course_name("体育（篮球）"), "体育(篮球)")


class TestSplitTeachers(unittest.TestCase):
    def test_chinese_with_primary_marker(self):
        tokens, has_primary = split_teachers("张三*，李四")
        self.assertEqual(tokens, ["张三", "李四"])
        self.assertTrue(has_primary)

    def test_separators(self):
        tokens, has_primary = split_teachers("张三、李四;王五/赵六")
        self.assertEqual(tokens, ["张三", "李四", "王五", "赵六"])
        self.assertFalse(has_primary)

    def test_english_name_merged(self):
        tokens, _ = split_teachers("Li Yuniu")
        self.assertEqual(tokens, ["Li Yuniu"])

    def test_trailing_deng_removed(self):
        tokens, _ = split_teachers("张三等")
        self.assertEqual(tokens, ["张三"])

    def test_mixed_chinese_english(self):
        tokens, _ = split_teachers("张三 Li Yuniu")
        self.assertEqual(tokens, ["张三", "Li Yuniu"])

    def test_placeholder_tokens_are_returned(self):
        # 占位名过滤由匹配层负责，拆分本身保留 token。
        tokens, _ = split_teachers("外聘1")
        self.assertEqual(tokens, ["外聘1"])


class TestNormalizeName(unittest.TestCase):
    def test_chinese_suffix_and_spaces(self):
        self.assertEqual(normalize_name(" 张三 老师 "), "张三")
        self.assertEqual(normalize_name("李四教授"), "李四")

    def test_star_removed(self):
        self.assertEqual(normalize_name("王五*"), "王五")

    def test_english_title_case(self):
        self.assertEqual(normalize_name("li yuniu"), "Li Yuniu")
        self.assertEqual(normalize_name("LI   YUN"), "Li Yun")


class TestCollegeMapping(unittest.TestCase):
    def test_cache_dept_to_std(self):
        self.assertEqual(CACHE_DEPT_TO_STD["化工学院"], "化学工程学院")
        self.assertEqual(CACHE_DEPT_TO_STD["临床医学院"], "华西临床医学院")
        self.assertEqual(CACHE_DEPT_TO_STD["文新学院"], "文学与新闻学院")
        self.assertEqual(CACHE_DEPT_TO_STD["数学学院"], "数学学院")

    def test_mapping_is_identity_for_standard_names(self):
        for standard in ("外国语学院", "体育学院", "法学院"):
            self.assertEqual(CACHE_DEPT_TO_STD[standard], standard)


if __name__ == "__main__":
    unittest.main()
