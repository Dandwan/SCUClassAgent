"""评价匹配测试（任务 010 s8）。

覆盖提案第 6 节的匹配路径：精确教师/课程、同名跨学院消歧、占位名过滤、
体育前缀、teacher-contain、教师匹配后 fuzzy、学院映射与无数据空结果。
测试数据全部在内存构造，不读取 `teacher-rating` 的真实用户数据。
"""

import unittest

from ratings.loader import RatingsData
from ratings.matcher import (
    COURSE_METHOD_EXACT,
    COURSE_METHOD_FUZZY,
    COURSE_METHOD_STRIP,
    COURSE_METHOD_TEACHER_CONTAIN,
    TEACHER_METHOD_EXACT,
    TEACHER_METHOD_NAME,
    is_placeholder,
    match_course,
    match_teacher,
    parse_teacher_names,
    resolve,
)


def _teacher(key, name, college, courses, evaluations=1):
    return {
        "key": key,
        "name": name,
        "college": college,
        "same_name_group": name,
        "aliases": [name],
        "course_ids": [course["id"] for course in courses],
        "courses": courses,
        "stats": {
            "course_count": len(courses),
            "evaluation_count": evaluations,
            "avg_rate": 4.0,
        },
        "evaluation_ids": [f"{key}-e{i}" for i in range(evaluations)],
    }


def _course(key, display_name, course_id, teachers=None, evaluations=1):
    return {
        "key": key,
        "display_name": display_name,
        "base_name": key,
        "course_ids": [course_id],
        "course_count": 1,
        "teachers": teachers or [],
        "stats": {
            "course_count": 1,
            "evaluation_count": evaluations,
            "avg_rate": 4.0,
        },
        "evaluation_ids": [f"{key}-e{i}" for i in range(evaluations)],
    }


def _data(teachers, courses):
    teachers_by_name = {}
    for teacher in teachers:
        teachers_by_name.setdefault(teacher["name"], []).append(teacher)
    return RatingsData(
        manifest={"schema_version": 1},
        schema_version=1,
        generated_at="",
        source="",
        counts={
            "teachers": len(teachers),
            "courses": len(courses),
            "evaluations": 0,
        },
        teachers=teachers,
        courses=courses,
        teachers_by_key={teacher["key"]: teacher for teacher in teachers},
        teachers_by_name=teachers_by_name,
        courses_by_key={course["key"]: course for course in courses},
    )


def _dataset():
    wu = _teacher(
        "吴永超|马克思主义学院",
        "吴永超",
        "马克思主义学院",
        [{"id": "c-mx", "name": "习近平新时代中国特色社会主义思想概论"}],
        evaluations=3,
    )
    wang = _teacher(
        "王五|马克思主义学院",
        "王五",
        "马克思主义学院",
        [{"id": "c-modern", "name": "中国近现代史纲要"}],
        evaluations=3,
    )
    li = _teacher(
        "李四|体育学院",
        "李四",
        "体育学院",
        [{"id": "c-basket", "name": "篮球"}],
        evaluations=4,
    )
    zhang_math = _teacher(
        "张三|数学学院",
        "张三",
        "数学学院",
        [{"id": "c-math", "name": "高等数学(1)"}],
        evaluations=10,
    )
    zhang_physics = _teacher(
        "张三|物理学院",
        "张三",
        "物理学院",
        [{"id": "c-phy", "name": "大学物理(1)"}],
        evaluations=2,
    )
    zhao = _teacher(
        "赵六|物理学院",
        "赵六",
        "物理学院",
        [{"id": "c-phy-exp", "name": "大学物理实验(1)"}],
        evaluations=2,
    )
    qian = _teacher(
        "钱七|华西基础医学与法医学院",
        "钱七",
        "华西基础医学与法医学院",
        [{"id": "c-forensic", "name": "法医学"}],
        evaluations=2,
    )

    courses = [
        _course(
            "习近平新时代中国特色社会主义思想概论",
            "习近平新时代中国特色社会主义思想概论",
            "c-mx",
            [{"key": wu["key"], "name": "吴永超", "college": "马克思主义学院"}],
            evaluations=3,
        ),
        _course(
            "中国近现代史纲要",
            "中国近现代史纲要",
            "c-modern",
            [{"key": wang["key"], "name": "王五", "college": "马克思主义学院"}],
            evaluations=3,
        ),
        _course(
            "篮球",
            "篮球",
            "c-basket",
            [{"key": li["key"], "name": "李四", "college": "体育学院"}],
            evaluations=4,
        ),
        _course(
            "高等数学(1)",
            "高等数学（Ⅰ）",
            "c-math",
            [{"key": zhang_math["key"], "name": "张三", "college": "数学学院"}],
            evaluations=10,
        ),
        _course(
            "大学物理(1)",
            "大学物理（Ⅰ）",
            "c-phy",
            [{"key": zhang_physics["key"], "name": "张三", "college": "物理学院"}],
            evaluations=2,
        ),
        _course(
            "大学物理实验(1)",
            "大学物理实验（Ⅰ）",
            "c-phy-exp",
            [{"key": zhao["key"], "name": "赵六", "college": "物理学院"}],
            evaluations=2,
        ),
        _course(
            "法医学",
            "法医学",
            "c-forensic",
            [{"key": qian["key"], "name": "钱七", "college": "华西基础医学与法医学院"}],
            evaluations=2,
        ),
    ]
    return _data(
        [wu, wang, li, zhang_math, zhang_physics, zhao, qian],
        courses,
    )


class TestTeacherMatching(unittest.TestCase):
    def setUp(self):
        self.data = _dataset()

    def test_exact_teacher_key(self):
        profile, method = match_teacher(
            self.data, "吴永超*", "马克思主义学院"
        )
        self.assertEqual(profile["key"], "吴永超|马克思主义学院")
        self.assertEqual(method, TEACHER_METHOD_EXACT)

    def test_unique_name_without_department(self):
        profile, method = match_teacher(self.data, "吴永超", "")
        self.assertEqual(profile["key"], "吴永超|马克思主义学院")
        self.assertEqual(method, TEACHER_METHOD_NAME)

    def test_duplicate_name_prefers_department(self):
        profile, method = match_teacher(self.data, "张三", "物理学院")
        self.assertEqual(profile["key"], "张三|物理学院")
        self.assertEqual(method, TEACHER_METHOD_EXACT)

    def test_duplicate_name_falls_back_to_most_evaluations(self):
        profile, method = match_teacher(self.data, "张三", "")
        self.assertEqual(profile["key"], "张三|数学学院")
        self.assertEqual(method, TEACHER_METHOD_NAME)

    def test_department_mapping(self):
        profile, method = match_teacher(self.data, "钱七", "基法学院")
        self.assertEqual(profile["key"], "钱七|华西基础医学与法医学院")
        self.assertEqual(method, TEACHER_METHOD_EXACT)

    def test_placeholder_filtered(self):
        self.assertEqual(parse_teacher_names("外聘1"), [])
        self.assertEqual(parse_teacher_names("张三*, 外聘3"), ["张三"])
        self.assertTrue(is_placeholder("外聘2"))
        self.assertFalse(is_placeholder("张三"))
        profile, method = match_teacher(self.data, "外聘1", "体育学院")
        self.assertIsNone(profile)
        self.assertIsNone(method)

    def test_unknown_teacher(self):
        profile, method = match_teacher(self.data, "不存在", "数学学院")
        self.assertIsNone(profile)
        self.assertIsNone(method)


class TestCourseMatching(unittest.TestCase):
    def setUp(self):
        self.data = _dataset()

    def test_exact_course(self):
        profile, method = match_course(
            self.data, "习近平新时代中国特色社会主义思想概论", None
        )
        self.assertEqual(profile["key"], "习近平新时代中国特色社会主义思想概论")
        self.assertEqual(method, COURSE_METHOD_EXACT)

    def test_fullwidth_roman_normalization(self):
        profile, method = match_course(self.data, "高等数学（Ⅰ）", None)
        self.assertEqual(profile["key"], "高等数学(1)")
        self.assertEqual(method, COURSE_METHOD_EXACT)

    def test_sports_prefix_stripped(self):
        li, _ = match_teacher(self.data, "李四", "体育学院")
        profile, method = match_course(self.data, "体育-2篮球", li)
        self.assertEqual(profile["key"], "篮球")
        self.assertEqual(method, COURSE_METHOD_STRIP)

    def test_teacher_contain(self):
        zhao, _ = match_teacher(self.data, "赵六", "物理学院")
        profile, method = match_course(self.data, "大学物理实验", zhao)
        self.assertEqual(profile["key"], "大学物理实验(1)")
        self.assertEqual(method, COURSE_METHOD_TEACHER_CONTAIN)

    def test_fuzzy_requires_teacher_match(self):
        # 没有教师时不启用 fuzzy。
        profile, method = match_course(self.data, "中国近代史纲要", None)
        self.assertIsNone(profile)
        self.assertIsNone(method)

        wang, _ = match_teacher(self.data, "王五", "马克思主义学院")
        profile, method = match_course(self.data, "中国近代史纲要", wang)
        self.assertEqual(profile["key"], "中国近现代史纲要")
        self.assertEqual(method, COURSE_METHOD_FUZZY)

    def test_course_miss(self):
        profile, method = match_course(self.data, "不存在的课程", None)
        self.assertIsNone(profile)
        self.assertIsNone(method)


class TestResolve(unittest.TestCase):
    def setUp(self):
        self.data = _dataset()

    def test_exact_resolution(self):
        result = resolve(
            self.data,
            "习近平新时代中国特色社会主义思想概论",
            "吴永超*",
            "马克思主义学院",
        )
        self.assertTrue(result.matched)
        self.assertEqual(result.teacher["key"], "吴永超|马克思主义学院")
        self.assertEqual(result.teacher_method, TEACHER_METHOD_EXACT)
        self.assertEqual(
            result.course["key"], "习近平新时代中国特色社会主义思想概论"
        )
        self.assertEqual(result.course_method, COURSE_METHOD_EXACT)

    def test_course_only_match(self):
        result = resolve(
            self.data,
            "习近平新时代中国特色社会主义思想概论",
            "未知教师",
            "马克思主义学院",
        )
        self.assertTrue(result.matched)
        self.assertIsNone(result.teacher)
        self.assertIsNone(result.teacher_method)
        self.assertEqual(result.course_method, COURSE_METHOD_EXACT)

    def test_sports_prefix_resolution(self):
        result = resolve(self.data, "体育-2篮球", "李四*", "体育学院")
        self.assertTrue(result.matched)
        self.assertEqual(result.teacher["key"], "李四|体育学院")
        self.assertEqual(result.course["key"], "篮球")
        self.assertEqual(result.course_method, COURSE_METHOD_STRIP)

    def test_same_name_cross_college(self):
        physics = resolve(self.data, "大学物理（Ⅰ）", "张三*", "物理学院")
        self.assertEqual(physics.teacher["key"], "张三|物理学院")

        math = resolve(self.data, "高等数学（Ⅰ）", "张三*", "数学学院")
        self.assertEqual(math.teacher["key"], "张三|数学学院")

    def test_placeholder_with_course_still_matches_course(self):
        result = resolve(self.data, "篮球", "外聘1", "体育学院")
        self.assertTrue(result.matched)
        self.assertIsNone(result.teacher)
        self.assertEqual(result.course["key"], "篮球")

    def test_no_data_returns_empty_result(self):
        result = resolve(None, "篮球", "李四", "体育学院")
        self.assertFalse(result.matched)
        self.assertIsNone(result.teacher)
        self.assertIsNone(result.course)
        self.assertIsNone(result.teacher_method)
        self.assertIsNone(result.course_method)


if __name__ == "__main__":
    unittest.main()
