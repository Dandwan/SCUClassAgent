"""评价数据加载与校验测试（任务 010 s7）。

使用临时目录构造小型数据集，覆盖正常加载、sha256/行数/schema
不一致、缺文件与非法 JSON。测试不读取 teacher-rating 的真实用户数据。
"""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from ratings.loader import RatingsLoadError, load_from_dir, read_manifest


def _jsonl(rows):
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


def _dataset():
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
    return {
        "teachers.jsonl": _jsonl(teachers),
        "courses.jsonl": _jsonl(courses),
        "evaluations.jsonl": _jsonl(evaluations),
    }


def _manifest(files, *, counts=None, schema_version=1, rows_override=None):
    rows_override = rows_override or {}
    counts = counts or {
        "teachers": 2,
        "courses": 1,
        "evaluations": 2,
    }
    files_meta = {}
    for name, content in files.items():
        rows = len([line for line in content.splitlines() if line.strip()])
        files_meta[name] = {
            "rows": rows_override.get(name, rows),
            "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
        }
    return {
        "schema_version": schema_version,
        "generated_at": "2026-12-16T07:08:34",
        "source": "测试数据",
        "counts": counts,
        "files": files_meta,
    }


class LoaderTestBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)

    def write_dataset(self, files=None, manifest=None):
        files = files if files is not None else _dataset()
        manifest = manifest if manifest is not None else _manifest(files)
        (self.dir / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
        )
        for name, content in files.items():
            (self.dir / name).write_text(content, encoding="utf-8")
        return manifest


class TestLoadValid(LoaderTestBase):
    def test_loads_and_builds_indexes(self):
        self.write_dataset()
        data = load_from_dir(self.dir)

        self.assertEqual(data.schema_version, 1)
        self.assertEqual(data.generated_at, "2026-12-16T07:08:34")
        self.assertEqual(data.source, "测试数据")
        self.assertEqual(
            data.counts, {"teachers": 2, "courses": 1, "evaluations": 2}
        )

        self.assertIn("张三|数学学院", data.teachers_by_key)
        self.assertEqual(len(data.teachers_by_name["张三"]), 1)
        self.assertEqual(len(data.teachers_by_name["李四"]), 1)
        self.assertIn("微积分(1)", data.courses_by_key)

        self.assertEqual(len(data.evals_by_id), 2)
        self.assertEqual(len(data.evals_by_teacher_key["张三|数学学院"]), 2)
        self.assertEqual(len(data.evals_by_teacher_key["李四|数学学院"]), 1)
        self.assertEqual(len(data.evals_by_course_key["微积分(1)"]), 1)

    def test_read_manifest_returns_valid_manifest(self):
        self.write_dataset()
        manifest = read_manifest(self.dir)
        self.assertEqual(manifest["schema_version"], 1)


class TestLoadFailures(LoaderTestBase):
    def test_missing_file(self):
        self.write_dataset()
        (self.dir / "courses.jsonl").unlink()
        with self.assertRaises(RatingsLoadError):
            load_from_dir(self.dir)

    def test_sha256_mismatch(self):
        self.write_dataset()
        path = self.dir / "teachers.jsonl"
        path.write_text(path.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        with self.assertRaises(RatingsLoadError) as ctx:
            load_from_dir(self.dir)
        self.assertIn("sha256", str(ctx.exception))

    def test_rows_mismatch(self):
        files = _dataset()
        manifest = _manifest(files, rows_override={"teachers.jsonl": 99})
        self.write_dataset(files, manifest)
        with self.assertRaises(RatingsLoadError) as ctx:
            load_from_dir(self.dir)
        self.assertIn("行数", str(ctx.exception))

    def test_counts_mismatch(self):
        files = _dataset()
        manifest = _manifest(
            files,
            counts={"teachers": 5, "courses": 1, "evaluations": 2},
        )
        self.write_dataset(files, manifest)
        with self.assertRaises(RatingsLoadError) as ctx:
            load_from_dir(self.dir)
        self.assertIn("counts", str(ctx.exception))

    def test_unsupported_schema_version(self):
        files = _dataset()
        manifest = _manifest(files, schema_version=2)
        self.write_dataset(files, manifest)
        with self.assertRaises(RatingsLoadError) as ctx:
            load_from_dir(self.dir)
        self.assertIn("schema_version", str(ctx.exception))

    def test_invalid_json_line(self):
        files = _dataset()
        files["courses.jsonl"] = "{not json}\n"
        manifest = _manifest(
            files,
            counts={"teachers": 2, "courses": 1, "evaluations": 2},
        )
        self.write_dataset(files, manifest)
        with self.assertRaises(RatingsLoadError) as ctx:
            load_from_dir(self.dir)
        self.assertIn("courses.jsonl", str(ctx.exception))

    def test_missing_manifest(self):
        (self.dir / "teachers.jsonl").write_text("", encoding="utf-8")
        with self.assertRaises(RatingsLoadError):
            load_from_dir(self.dir)


if __name__ == "__main__":
    unittest.main()
