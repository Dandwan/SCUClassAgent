"""评价数据管理 API 测试（任务 010 s7）。

覆盖 status / import / toggle / delete：正常 zip、超大、损坏、路径穿越、
绝对路径、符号链接、缺文件、sha256 错误与失败回滚。所有 zip 与数据目录均在
临时目录，不读取 teacher-rating 的真实用户数据，也不写入项目目录。
"""

import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from config import settings
from routers import ratings as ratings_router
from ratings.store import ALLOWED_FILES, get_store

APPROVED_FILES = {
    "manifest.json",
    "teachers.jsonl",
    "courses.jsonl",
    "evaluations.jsonl",
}


def _jsonl(rows):
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


def _parts(source="测试数据", generated_at="2026-12-16T07:08:34"):
    teachers = [
        {
            "key": "张三|数学学院",
            "name": "张三",
            "college": "数学学院",
            "course_ids": ["c1"],
            "stats": {"evaluation_count": 1, "avg_rate": 5.0},
            "evaluation_ids": ["e1"],
        },
        {
            "key": "李四|数学学院",
            "name": "李四",
            "college": "数学学院",
            "course_ids": ["c2"],
            "stats": {"evaluation_count": 1, "avg_rate": 3.0},
            "evaluation_ids": ["e2"],
        },
    ]
    courses = [
        {
            "key": "微积分(1)",
            "display_name": "微积分（Ⅰ）",
            "base_name": "微积分",
            "course_ids": ["c1"],
            "course_count": 1,
            "teachers": [{"key": "张三|数学学院", "name": "张三", "college": "数学学院"}],
            "stats": {"evaluation_count": 1, "avg_rate": 5.0},
            "evaluation_ids": ["e1"],
        }
    ]
    evaluations = [
        {
            "id": "e1",
            "course_id": "c1",
            "course_name": "微积分（Ⅰ）",
            "course_name_norm": "微积分(1)",
            "teacher_keys": ["张三|数学学院"],
            "rate": 5.0,
            "description": "讲得很好",
            "joint_course": False,
        },
        {
            "id": "e2",
            "course_id": "c2",
            "course_name": "线性代数",
            "course_name_norm": "线性代数",
            "teacher_keys": ["张三|数学学院", "李四|数学学院"],
            "rate": 3.0,
            "description": "一般",
            "joint_course": True,
        },
    ]
    files = {
        "teachers.jsonl": _jsonl(teachers),
        "courses.jsonl": _jsonl(courses),
        "evaluations.jsonl": _jsonl(evaluations),
    }
    manifest = {
        "schema_version": 1,
        "generated_at": generated_at,
        "source": source,
        "counts": {"teachers": 2, "courses": 1, "evaluations": 2},
        "files": {
            name: {
                "rows": len([line for line in content.splitlines() if line.strip()]),
                "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
            }
            for name, content in files.items()
        },
    }
    return manifest, files


def _zip(manifest, files, extra=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "manifest.json", json.dumps(manifest, ensure_ascii=False)
        )
        for name, content in files.items():
            archive.writestr(name, content)
        for name, content in (extra or {}).items():
            archive.writestr(name, content)
    return buf.getvalue()


def _valid_zip(**kwargs):
    manifest, files = _parts(**kwargs)
    return _zip(manifest, files)


class RatingsApiTestBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.base = self.tmp / "ratings"
        self.state_file = self.tmp / "ratings.json"

        self._orig_dir = settings.RATINGS_DIR
        self._orig_max = settings.RATINGS_MAX_ZIP_MB
        settings.RATINGS_DIR = str(self.base)
        settings.RATINGS_MAX_ZIP_MB = 50
        self.addCleanup(
            lambda: setattr(settings, "RATINGS_DIR", self._orig_dir)
        )
        self.addCleanup(
            lambda: setattr(
                settings, "RATINGS_MAX_ZIP_MB", self._orig_max
            )
        )

        store = get_store()
        store.reset()
        self.addCleanup(store.reset)

        app = FastAPI()
        app.include_router(ratings_router.router, prefix="/api")
        self.client = TestClient(app)

    def import_bytes(self, content, filename="ratings.zip"):
        return self.client.post(
            "/api/ratings/import",
            files={"file": (filename, content, "application/zip")},
        )

    def status(self):
        resp = self.client.get("/api/ratings/status")
        self.assertEqual(resp.status_code, 200, resp.text)
        return resp.json()["data"]

    def search_teachers(self, q="", **params):
        return self.client.get(
            "/api/ratings/teachers", params={"q": q, **params}
        )

    def search_courses(self, q="", **params):
        return self.client.get(
            "/api/ratings/courses", params={"q": q, **params}
        )

    def teacher_detail(self, key, **params):
        return self.client.get(
            "/api/ratings/teachers/detail", params={"key": key, **params}
        )

    def course_detail(self, key, **params):
        return self.client.get(
            "/api/ratings/courses/detail", params={"key": key, **params}
        )


def _rich_parts(generated_at="2026-12-16T07:08:34"):
    """构造覆盖搜索/匹配/分页的评价数据（全部为合成数据）。"""
    mx_ids = [f"e-mx-{i}" for i in range(1, 4)]
    math_ids = [f"e-math-{i}" for i in range(1, 26)]
    phy_ids = [f"e-phy-{i}" for i in range(1, 3)]
    basket_ids = [f"e-basket-{i}" for i in range(1, 5)]

    wu_course = {
        "id": "c-mx",
        "name": "习近平新时代中国特色社会主义思想概论",
        "campus": "江安",
        "category": 33,
        "rate": 4.0,
    }
    teachers = [
        {
            "key": "吴永超|马克思主义学院",
            "name": "吴永超",
            "college": "马克思主义学院",
            "same_name_group": "吴永超",
            "aliases": ["吴永超"],
            "course_ids": ["c-mx"],
            "courses": [wu_course],
            "stats": {
                "course_count": 1,
                "evaluation_count": 3,
                "independent_eval_count": 3,
                "joint_eval_count": 0,
                "avg_rate": 4.333,
                "avg_rate_independent": 4.333,
                "rate_dist": {"4.0": 2, "5.0": 1},
                "check_dist": {"10": 1, "80": 1, "90": 1},
                "score_dist": {"40": 1, "50": 2},
                "exam_dist": {"10": 2, "20": 1},
                "campuses": ["江安"],
                "categories": [33],
            },
            "evaluation_ids": mx_ids,
        },
        {
            "key": "张三|数学学院",
            "name": "张三",
            "college": "数学学院",
            "same_name_group": "张三",
            "aliases": ["张三"],
            "course_ids": ["c-math"],
            "courses": [{"id": "c-math", "name": "高等数学(1)", "campus": "江安",
                         "category": 34, "rate": 4.2}],
            "stats": {"course_count": 1, "evaluation_count": 25,
                      "avg_rate": 4.2, "rate_dist": {"4.0": 25}},
            "evaluation_ids": math_ids,
        },
        {
            "key": "张三|物理学院",
            "name": "张三",
            "college": "物理学院",
            "same_name_group": "张三",
            "aliases": ["张三"],
            "course_ids": ["c-phy"],
            "courses": [{"id": "c-phy", "name": "大学物理(1)", "campus": "江安",
                         "category": 34, "rate": 4.0}],
            "stats": {"course_count": 1, "evaluation_count": 2,
                      "avg_rate": 4.0, "rate_dist": {"4.0": 2}},
            "evaluation_ids": phy_ids,
        },
        {
            "key": "李四|体育学院",
            "name": "李四",
            "college": "体育学院",
            "same_name_group": "李四",
            "aliases": ["李四"],
            "course_ids": ["c-basket"],
            "courses": [{"id": "c-basket", "name": "篮球", "campus": "江安",
                         "category": 32, "rate": 4.5}],
            "stats": {"course_count": 1, "evaluation_count": 4,
                      "avg_rate": 4.5, "rate_dist": {"4.0": 1, "5.0": 3}},
            "evaluation_ids": basket_ids,
        },
    ]
    courses = [
        {
            "key": "习近平新时代中国特色社会主义思想概论",
            "display_name": "习近平新时代中国特色社会主义思想概论",
            "base_name": "习近平新时代中国特色社会主义思想概论",
            "course_ids": ["c-mx"],
            "course_count": 2,
            "teachers": [{"key": "吴永超|马克思主义学院", "name": "吴永超",
                          "college": "马克思主义学院"}],
            "campuses": ["江安"],
            "categories": [33],
            "stats": {
                "evaluation_count": 3,
                "avg_rate": 4.333,
                "rate_dist": {"4.0": 2, "5.0": 1},
                "check_dist": {"10": 1, "80": 1, "90": 1},
                "score_dist": {"40": 1, "50": 2},
                "exam_dist": {"10": 2, "20": 1},
            },
            "evaluation_ids": mx_ids,
        },
        {
            "key": "高等数学(1)",
            "display_name": "高等数学（Ⅰ）",
            "base_name": "高等数学",
            "course_ids": ["c-math"],
            "course_count": 1,
            "teachers": [{"key": "张三|数学学院", "name": "张三",
                          "college": "数学学院"}],
            "campuses": ["江安"],
            "categories": [34],
            "stats": {"evaluation_count": 25, "avg_rate": 4.2,
                      "rate_dist": {"4.0": 25}},
            "evaluation_ids": math_ids,
        },
        {
            "key": "大学物理(1)",
            "display_name": "大学物理（Ⅰ）",
            "base_name": "大学物理",
            "course_ids": ["c-phy"],
            "course_count": 1,
            "teachers": [{"key": "张三|物理学院", "name": "张三",
                          "college": "物理学院"}],
            "campuses": ["江安"],
            "categories": [34],
            "stats": {"evaluation_count": 2, "avg_rate": 4.0,
                      "rate_dist": {"4.0": 2}},
            "evaluation_ids": phy_ids,
        },
        {
            "key": "篮球",
            "display_name": "篮球",
            "base_name": "篮球",
            "course_ids": ["c-basket"],
            "course_count": 1,
            "teachers": [{"key": "李四|体育学院", "name": "李四",
                          "college": "体育学院"}],
            "campuses": ["江安"],
            "categories": [32],
            "stats": {"evaluation_count": 4, "avg_rate": 4.5,
                      "rate_dist": {"4.0": 1, "5.0": 3}},
            "evaluation_ids": basket_ids,
        },
    ]

    evaluations = []
    for index, eval_id in enumerate(mx_ids):
        evaluations.append({
            "id": eval_id,
            "course_id": "c-mx",
            "course_name": "习近平新时代中国特色社会主义思想概论",
            "course_name_norm": "习近平新时代中国特色社会主义思想概论",
            "teacher_keys": ["吴永超|马克思主义学院"],
            "college_norm": "马克思主义学院",
            "campus": "江安",
            "rate": 5.0 if index == 0 else 4.0,
            "check_probability": [10, 80, 90][index],
            "score": [50, 50, 40][index],
            "exam_method": [20, 10, 10][index],
            "description": f"吴永超评价 {index + 1}",
            "created_at": f"2026-07-{10 + index:02d}T10:00:00+08:00",
            "status": 90,
            "extras": {},
            "joint_course": False,
        })
    for index, eval_id in enumerate(math_ids):
        evaluations.append({
            "id": eval_id,
            "course_id": "c-math",
            "course_name": "高等数学（Ⅰ）",
            "course_name_norm": "高等数学(1)",
            "teacher_keys": ["张三|数学学院"],
            "college_norm": "数学学院",
            "campus": "江安",
            "rate": 4.0,
            "check_probability": 20,
            "score": 50,
            "exam_method": 20,
            "description": f"数学评价 {index + 1}",
            "created_at": f"2026-03-{index + 1:02d}T10:00:00+08:00",
            "status": 90,
            "extras": {},
            "joint_course": False,
        })
    for index, eval_id in enumerate(phy_ids):
        evaluations.append({
            "id": eval_id,
            "course_id": "c-phy",
            "course_name": "大学物理（Ⅰ）",
            "course_name_norm": "大学物理(1)",
            "teacher_keys": ["张三|物理学院"],
            "college_norm": "物理学院",
            "campus": "江安",
            "rate": 4.0,
            "check_probability": 20,
            "score": 50,
            "exam_method": 20,
            "description": f"物理评价 {index + 1}",
            "created_at": f"2026-04-{index + 1:02d}T10:00:00+08:00",
            "status": 90,
            "extras": {},
            "joint_course": False,
        })
    for index, eval_id in enumerate(basket_ids):
        evaluations.append({
            "id": eval_id,
            "course_id": "c-basket",
            "course_name": "篮球",
            "course_name_norm": "篮球",
            "teacher_keys": ["李四|体育学院"],
            "college_norm": "体育学院",
            "campus": "江安",
            "rate": 5.0 if index else 4.0,
            "check_probability": 90,
            "score": 50,
            "exam_method": 10,
            "description": f"篮球评价 {index + 1}",
            "created_at": f"2026-05-{index + 1:02d}T10:00:00+08:00",
            "status": 90,
            "extras": {},
            "joint_course": False,
        })

    files = {
        "teachers.jsonl": _jsonl(teachers),
        "courses.jsonl": _jsonl(courses),
        "evaluations.jsonl": _jsonl(evaluations),
    }
    manifest = {
        "schema_version": 1,
        "generated_at": generated_at,
        "source": "合成测试数据",
        "counts": {
            "teachers": len(teachers),
            "courses": len(courses),
            "evaluations": len(evaluations),
        },
        "files": {
            name: {
                "rows": len(content.splitlines()),
                "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
            }
            for name, content in files.items()
        },
    }
    return manifest, files


def _rich_zip():
    manifest, files = _rich_parts()
    return _zip(manifest, files)


class RichRatingsApiTestBase(RatingsApiTestBase):
    def setUp(self):
        super().setUp()
        resp = self.import_bytes(_rich_zip())
        self.assertEqual(resp.status_code, 200, resp.text)


class TestTeacherSearch(RichRatingsApiTestBase):
    def test_search_by_name(self):
        resp = self.search_teachers("吴永超")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertEqual(data["total"], 1)
        teacher = data["items"][0]
        self.assertEqual(teacher["key"], "吴永超|马克思主义学院")
        self.assertEqual(teacher["avg_rate"], 4.333)
        self.assertEqual(teacher["evaluation_count"], 3)
        self.assertEqual(teacher["check_dist"], {"10": 1, "80": 1, "90": 1})
        self.assertEqual(teacher["score_dist"], {"40": 1, "50": 2})

    def test_search_same_name_returns_both_colleges(self):
        resp = self.search_teachers("张三")
        data = resp.json()["data"]
        self.assertEqual(data["total"], 2)
        keys = {item["key"] for item in data["items"]}
        self.assertEqual(keys, {"张三|数学学院", "张三|物理学院"})

    def test_search_empty_query_lists_all(self):
        data = self.search_teachers().json()["data"]
        self.assertEqual(data["total"], 4)
        self.assertEqual(data["limit"], 20)

    def test_search_pagination(self):
        data = self.search_teachers(limit=2, offset=0).json()["data"]
        self.assertEqual(len(data["items"]), 2)
        second = self.search_teachers(limit=2, offset=2).json()["data"]
        self.assertEqual(len(second["items"]), 2)
        first_page = {item["key"] for item in data["items"]}
        second_page = {item["key"] for item in second["items"]}
        self.assertFalse(first_page & second_page)


class TestCourseSearch(RichRatingsApiTestBase):
    def test_search_course_by_name(self):
        data = self.search_courses("习近平").json()["data"]
        self.assertEqual(data["total"], 1)
        course = data["items"][0]
        self.assertEqual(course["key"], "习近平新时代中国特色社会主义思想概论")
        self.assertEqual(course["avg_rate"], 4.333)
        self.assertEqual(course["evaluation_count"], 3)

    def test_search_normalizes_fullwidth_roman(self):
        data = self.search_courses("高等数学（Ⅰ）").json()["data"]
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["items"][0]["key"], "高等数学(1)")

    def test_search_unknown_returns_empty(self):
        data = self.search_courses("不存在的课程").json()["data"]
        self.assertEqual(data["total"], 0)
        self.assertEqual(data["items"], [])


class TestDetails(RichRatingsApiTestBase):
    def test_teacher_detail_includes_profile_and_evaluations(self):
        resp = self.teacher_detail("吴永超|马克思主义学院")
        self.assertEqual(resp.status_code, 200, resp.text)
        detail = resp.json()["data"]
        self.assertEqual(detail["name"], "吴永超")
        self.assertEqual(detail["college"], "马克思主义学院")
        self.assertEqual(detail["avg_rate"], 4.333)
        self.assertEqual(len(detail["courses"]), 1)
        self.assertEqual(detail["evaluations"]["total"], 3)
        self.assertEqual(len(detail["evaluations"]["items"]), 3)
        item = detail["evaluations"]["items"][0]
        self.assertIn("description", item)
        self.assertNotIn("owner", item)
        # 详情不返回内部 id 列表、manifest 或原始文件内容。
        self.assertNotIn("evaluation_ids", detail)
        self.assertNotIn("manifest", detail)

    def test_course_detail_pagination(self):
        resp = self.course_detail("高等数学(1)", limit=20, offset=0)
        self.assertEqual(resp.status_code, 200, resp.text)
        detail = resp.json()["data"]
        self.assertEqual(detail["key"], "高等数学(1)")
        self.assertEqual(detail["display_name"], "高等数学（Ⅰ）")
        self.assertEqual(detail["evaluations"]["total"], 25)
        self.assertEqual(len(detail["evaluations"]["items"]), 20)
        self.assertEqual(detail["evaluations"]["limit"], 20)

        page2 = self.course_detail("高等数学(1)", limit=10, offset=20).json()["data"]
        self.assertEqual(page2["evaluations"]["total"], 25)
        self.assertEqual(len(page2["evaluations"]["items"]), 5)
        self.assertEqual(page2["evaluations"]["offset"], 20)

    def test_course_detail_does_not_include_attendance(self):
        detail = self.course_detail("篮球").json()["data"]
        # 课程档案可保留 check_dist 统计，但不应有考勤字段泄露到评价条目之外。
        self.assertNotIn("check_frequency", detail)
        self.assertNotIn("owner", detail["evaluations"]["items"][0])

    def test_detail_unknown_key_is_readable_404(self):
        resp = self.teacher_detail("不存在|无")
        self.assertEqual(resp.status_code, 404, resp.text)
        body = resp.json()
        self.assertFalse(body["success"])
        self.assertIn("未找到", body["error"])

    def test_detail_limit_is_clamped(self):
        detail = self.course_detail("高等数学(1)", limit=500).json()["data"]
        self.assertEqual(detail["evaluations"]["limit"], 100)


class TestResolveApi(RichRatingsApiTestBase):
    def test_resolve_exact(self):
        resp = self.client.post(
            "/api/ratings/resolve",
            json={
                "course_name": "习近平新时代中国特色社会主义思想概论",
                "teacher": "吴永超*",
                "department": "马克思主义学院",
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]
        self.assertTrue(data["matched"])
        self.assertEqual(data["teacher"]["key"], "吴永超|马克思主义学院")
        self.assertEqual(data["teacher"]["avg_rate"], 4.333)
        self.assertEqual(data["course"]["key"], "习近平新时代中国特色社会主义思想概论")
        self.assertEqual(
            data["match"],
            {"teacher_method": "exact", "course_method": "exact"},
        )
        # resolve 不返回评价明细。
        self.assertNotIn("evaluations", data)
        self.assertNotIn("evaluations", data["teacher"])

    def test_resolve_sports_prefix(self):
        data = self.client.post(
            "/api/ratings/resolve",
            json={
                "course_name": "体育-2篮球",
                "teacher": "李四*",
                "department": "体育学院",
            },
        ).json()["data"]
        self.assertTrue(data["matched"])
        self.assertEqual(data["course"]["key"], "篮球")
        self.assertEqual(data["match"]["course_method"], "strip")

    def test_resolve_same_name_cross_college(self):
        physics = self.client.post(
            "/api/ratings/resolve",
            json={"course_name": "大学物理（Ⅰ）", "teacher": "张三*",
                  "department": "物理学院"},
        ).json()["data"]
        self.assertEqual(physics["teacher"]["key"], "张三|物理学院")

        math = self.client.post(
            "/api/ratings/resolve",
            json={"course_name": "高等数学（Ⅰ）", "teacher": "张三*",
                  "department": "数学学院"},
        ).json()["data"]
        self.assertEqual(math["teacher"]["key"], "张三|数学学院")

    def test_resolve_batch(self):
        resp = self.client.post(
            "/api/ratings/resolve-batch",
            json={
                "items": [
                    {
                        "course_code": "MATH101",
                        "seq_code": "01",
                        "course_name": "高等数学（Ⅰ）",
                        "teacher": "张三*",
                        "department": "数学学院",
                    },
                    {
                        "course_code": "SPORT02",
                        "seq_code": "03",
                        "course_name": "体育-2篮球",
                        "teacher": "李四*",
                        "department": "体育学院",
                    },
                ]
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        items = resp.json()["data"]["items"]
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["course_code"], "MATH101")
        self.assertEqual(items[0]["seq_code"], "01")
        self.assertTrue(items[0]["matched"])
        self.assertEqual(items[0]["course"]["key"], "高等数学(1)")
        self.assertEqual(items[1]["course_code"], "SPORT02")
        self.assertEqual(items[1]["course"]["key"], "篮球")
        self.assertNotIn("evaluations", items[0])

    def test_resolve_batch_empty(self):
        data = self.client.post(
            "/api/ratings/resolve-batch", json={"items": []}
        ).json()["data"]
        self.assertEqual(data["items"], [])


class TestDisabledData(RatingsApiTestBase):
    def test_search_returns_empty_before_import(self):
        teacher_data = self.search_teachers().json()["data"]
        self.assertEqual(teacher_data["items"], [])
        self.assertEqual(teacher_data["total"], 0)
        course_data = self.search_courses().json()["data"]
        self.assertEqual(course_data["items"], [])
        self.assertEqual(course_data["total"], 0)

    def test_resolve_returns_unmatched_before_import(self):
        data = self.client.post(
            "/api/ratings/resolve",
            json={"course_name": "篮球", "teacher": "李四", "department": "体育学院"},
        ).json()["data"]
        self.assertFalse(data["matched"])
        self.assertIsNone(data["teacher"])
        self.assertIsNone(data["course"])

    def test_detail_returns_readable_error_before_import(self):
        resp = self.client.get(
            "/api/ratings/teachers/detail", params={"key": "张三|数学学院"}
        )
        self.assertEqual(resp.status_code, 404, resp.text)
        self.assertIn("未启用", resp.json()["error"])

    def test_search_empty_after_toggle_off(self):
        self.import_bytes(_rich_zip())
        self.client.post("/api/ratings/toggle", json={"enabled": False})
        self.assertEqual(self.search_teachers("吴永超").json()["data"]["total"], 0)
        data = self.client.post(
            "/api/ratings/resolve",
            json={"course_name": "篮球", "teacher": "李四", "department": "体育学院"},
        ).json()["data"]
        self.assertFalse(data["matched"])


class TestStatus(RatingsApiTestBase):
    def test_initial_status_is_empty_and_disabled(self):
        data = self.status()
        self.assertFalse(data["enabled"])
        self.assertFalse(data["data_present"])
        self.assertIsNone(data["schema_version"])
        self.assertEqual(
            data["counts"],
            {"teachers": 0, "courses": 0, "evaluations": 0},
        )
        self.assertFalse(self.base.exists())

    def test_toggle_without_data_is_rejected(self):
        resp = self.client.post(
            "/api/ratings/toggle", json={"enabled": True}
        )
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertFalse(resp.json()["success"])


class TestImport(RatingsApiTestBase):
    def test_import_success_persists_outside_project(self):
        resp = self.import_bytes(_valid_zip())
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]

        self.assertTrue(data["enabled"])
        self.assertTrue(data["data_present"])
        self.assertEqual(data["schema_version"], 1)
        self.assertEqual(data["generated_at"], "2026-12-16T07:08:34")
        self.assertEqual(data["source"], "测试数据")
        self.assertIsNotNone(data["imported_at"])
        self.assertEqual(
            data["counts"],
            {"teachers": 2, "courses": 1, "evaluations": 2},
        )

        self.assertTrue((self.base / "data" / "manifest.json").is_file())
        self.assertTrue(self.state_file.is_file())
        # 状态文件是 RATINGS_DIR 的同级 ratings.json。
        state = json.loads(self.state_file.read_text("utf-8"))
        self.assertTrue(state["enabled"])

    def test_status_after_import_matches(self):
        self.import_bytes(_valid_zip())
        data = self.status()
        self.assertTrue(data["enabled"])
        self.assertEqual(data["counts"]["teachers"], 2)

    def test_second_import_replaces_data(self):
        self.import_bytes(_valid_zip(generated_at="2026-01-01T00:00:00"))
        resp = self.import_bytes(_valid_zip(generated_at="2026-12-16T07:08:34"))
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertEqual(
            self.status()["generated_at"], "2026-12-16T07:08:34"
        )
        leftovers = [
            p.name
            for p in self.base.iterdir()
            if p.name.startswith(".import-") or p.name.startswith(".backup-")
        ]
        self.assertEqual(leftovers, [])


class TestImportRejections(RatingsApiTestBase):
    def test_oversized_zip(self):
        settings.RATINGS_MAX_ZIP_MB = 1
        resp = self.import_bytes(b"x" * (1024 * 1024 + 1))
        self.assertEqual(resp.status_code, 413, resp.text)
        self.assertFalse(self.status()["data_present"])

    def test_corrupt_zip(self):
        resp = self.import_bytes(b"not a zip file")
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn("zip", resp.json()["error"])

    def test_path_traversal_entry(self):
        manifest, files = _parts()
        content = _zip(manifest, files, extra={"../evil.json": "x"})
        resp = self.import_bytes(content)
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertFalse((self.tmp / "evil.json").exists())
        self.assertFalse(self.status()["data_present"])

    def test_absolute_path_entry(self):
        manifest, files = _parts()
        content = _zip(manifest, files, extra={"/tmp/evil.json": "x"})
        resp = self.import_bytes(content)
        self.assertEqual(resp.status_code, 400, resp.text)

    def test_symlink_entry(self):
        manifest, files = _parts()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr(
                "manifest.json", json.dumps(manifest, ensure_ascii=False)
            )
            archive.writestr("courses.jsonl", files["courses.jsonl"])
            archive.writestr("evaluations.jsonl", files["evaluations.jsonl"])
            info = zipfile.ZipInfo("teachers.jsonl")
            info.create_system = 3
            info.external_attr = 0o120777 << 16
            archive.writestr(info, "")

        resp = self.import_bytes(buf.getvalue())
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn("符号链接", resp.json()["error"])

    def test_missing_file(self):
        manifest, files = _parts()
        del files["courses.jsonl"]
        content = _zip(manifest, files)
        resp = self.import_bytes(content)
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn("zip", resp.json()["error"])

    def test_sha256_error_rolls_back(self):
        self.assertEqual(self.import_bytes(_valid_zip()).status_code, 200)
        before = self.status()
        before_teachers = (
            self.base / "data" / "teachers.jsonl"
        ).read_bytes()

        manifest, files = _parts(generated_at="2027-01-01T00:00:00")
        tampered = dict(files)
        tampered["teachers.jsonl"] = files["teachers.jsonl"] + "\n"
        resp = self.import_bytes(_zip(manifest, tampered))
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn("sha256", resp.json()["error"])

        after = self.status()
        self.assertEqual(after["counts"], before["counts"])
        self.assertEqual(after["generated_at"], before["generated_at"])
        self.assertEqual(after["imported_at"], before["imported_at"])
        self.assertEqual(
            (self.base / "data" / "teachers.jsonl").read_bytes(),
            before_teachers,
        )

    def test_unsupported_schema_version(self):
        manifest, files = _parts()
        manifest["schema_version"] = 2
        resp = self.import_bytes(_zip(manifest, files))
        self.assertEqual(resp.status_code, 400, resp.text)
        self.assertIn("schema_version", resp.json()["error"])


class TestToggleAndDelete(RatingsApiTestBase):
    def test_toggle_off_and_on(self):
        self.import_bytes(_valid_zip())

        off = self.client.post(
            "/api/ratings/toggle", json={"enabled": False}
        )
        self.assertEqual(off.status_code, 200, off.text)
        self.assertFalse(off.json()["data"]["enabled"])
        self.assertTrue(off.json()["data"]["data_present"])

        on = self.client.post(
            "/api/ratings/toggle", json={"enabled": True}
        )
        self.assertEqual(on.status_code, 200, on.text)
        self.assertTrue(on.json()["data"]["enabled"])

    def test_delete_removes_data_and_state(self):
        self.import_bytes(_valid_zip())
        resp = self.client.delete("/api/ratings/data")
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json()["data"]

        self.assertFalse(data["enabled"])
        self.assertFalse(data["data_present"])
        self.assertEqual(
            data["counts"],
            {"teachers": 0, "courses": 0, "evaluations": 0},
        )
        self.assertFalse((self.base / "data").exists())
        self.assertFalse(self.state_file.exists())

        # 可重复删除
        again = self.client.delete("/api/ratings/data")
        self.assertEqual(again.status_code, 200, again.text)

        # 删除后可重新导入
        self.assertEqual(self.import_bytes(_valid_zip()).status_code, 200)


class TestAllowedFiles(unittest.TestCase):
    def test_allowed_files_whitelist(self):
        self.assertEqual(ALLOWED_FILES, APPROVED_FILES)


if __name__ == "__main__":
    unittest.main()
