"""评价数据加载、校验与内存索引。

从数据目录读取 `manifest.json`、`teachers.jsonl`、`courses.jsonl`、
`evaluations.jsonl`，校验：

- manifest 的 `schema_version` 受支持；
- manifest 声明的每个文件均存在，sha256 与行数一致；
- manifest 的 `counts` 与实际行数一致；
- 每行是可解析的 JSON 对象。

任一校验失败即抛 `RatingsLoadError`，调用方不得使用部分数据。加载成功后
建立按 key/id 索引，供后续搜索与匹配使用。本模块只读本机文件，不访问网络。
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List

MANIFEST_FILE = "manifest.json"
SCHEMA_VERSION = 1
SUPPORTED_SCHEMA_VERSIONS = frozenset({SCHEMA_VERSION})

# 文件名 -> manifest.counts 中的键
JSONL_FILES: Dict[str, str] = {
    "teachers.jsonl": "teachers",
    "courses.jsonl": "courses",
    "evaluations.jsonl": "evaluations",
}

_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class RatingsLoadError(RuntimeError):
    """评价数据缺失、损坏或与 manifest 不一致。"""


@dataclass(frozen=True)
class RatingsData:
    """已校验并建立索引的评价数据。"""

    manifest: dict
    schema_version: int
    generated_at: str
    source: str
    counts: Dict[str, int]
    teachers: List[dict] = field(default_factory=list)
    courses: List[dict] = field(default_factory=list)
    teachers_by_key: Dict[str, dict] = field(default_factory=dict)
    teachers_by_name: Dict[str, List[dict]] = field(default_factory=dict)
    courses_by_key: Dict[str, dict] = field(default_factory=dict)
    evals_by_id: Dict[str, dict] = field(default_factory=dict)
    evals_by_teacher_key: Dict[str, List[dict]] = field(default_factory=dict)
    evals_by_course_key: Dict[str, List[dict]] = field(default_factory=dict)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _read_json_file(path: Path, label: str) -> dict:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise RatingsLoadError(f"无法读取 {label}：{exc}") from exc
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise RatingsLoadError(f"{label} 不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise RatingsLoadError(f"{label} 必须是 JSON 对象")
    return data


def _read_jsonl(path: Path, label: str) -> List[dict]:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise RatingsLoadError(f"无法读取 {label}：{exc}") from exc

    rows: List[dict] = []
    for lineno, line in enumerate(raw.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError as exc:
            raise RatingsLoadError(f"{label} 第 {lineno} 行不是合法 JSON：{exc}") from exc
        if not isinstance(row, dict):
            raise RatingsLoadError(f"{label} 第 {lineno} 行必须是 JSON 对象")
        rows.append(row)
    return rows


def _validate_manifest(manifest: dict) -> None:
    version = manifest.get("schema_version")
    if version not in SUPPORTED_SCHEMA_VERSIONS:
        raise RatingsLoadError(
            f"不支持的 schema_version：{version!r}（支持 {sorted(SUPPORTED_SCHEMA_VERSIONS)}）"
        )

    files = manifest.get("files")
    if not isinstance(files, dict):
        raise RatingsLoadError("manifest 缺少 files 字段")

    for filename in JSONL_FILES:
        info = files.get(filename)
        if not isinstance(info, dict):
            raise RatingsLoadError(f"manifest 缺少 {filename} 的校验信息")
        rows = info.get("rows")
        if not isinstance(rows, int) or isinstance(rows, bool) or rows < 0:
            raise RatingsLoadError(f"manifest 中 {filename} 的 rows 非法")
        sha = info.get("sha256")
        if not isinstance(sha, str) or not _SHA256_RE.match(sha):
            raise RatingsLoadError(f"manifest 中 {filename} 的 sha256 非法")

    counts = manifest.get("counts")
    if not isinstance(counts, dict):
        raise RatingsLoadError("manifest 缺少 counts 字段")
    for key in JSONL_FILES.values():
        value = counts.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise RatingsLoadError(f"manifest 中 counts.{key} 非法")


def read_manifest(data_dir: Path) -> dict:
    """读取并校验 manifest 结构（不校验各数据文件的 sha256/行数）。"""
    path = Path(data_dir) / MANIFEST_FILE
    if not path.is_file():
        raise RatingsLoadError(f"缺少 {MANIFEST_FILE}")
    manifest = _read_json_file(path, MANIFEST_FILE)
    _validate_manifest(manifest)
    return manifest


def _build_index(teachers: List[dict], courses: List[dict], evals: List[dict]) -> dict:
    teachers_by_key: Dict[str, dict] = {}
    teachers_by_name: Dict[str, List[dict]] = {}
    for teacher in teachers:
        key = teacher.get("key")
        name = teacher.get("name")
        if not isinstance(key, str) or not key:
            raise RatingsLoadError("teachers.jsonl 存在缺少 key 的记录")
        if not isinstance(name, str) or not name:
            raise RatingsLoadError(f"教师 {key} 缺少 name")
        teachers_by_key[key] = teacher
        teachers_by_name.setdefault(name, []).append(teacher)

    courses_by_key: Dict[str, dict] = {}
    for course in courses:
        key = course.get("key")
        if not isinstance(key, str) or not key:
            raise RatingsLoadError("courses.jsonl 存在缺少 key 的记录")
        courses_by_key[key] = course

    evals_by_id: Dict[str, dict] = {}
    evals_by_teacher_key: Dict[str, List[dict]] = {}
    evals_by_course_key: Dict[str, List[dict]] = {}
    for evaluation in evals:
        eval_id = evaluation.get("id")
        if not isinstance(eval_id, str) or not eval_id:
            raise RatingsLoadError("evaluations.jsonl 存在缺少 id 的记录")
        evals_by_id[eval_id] = evaluation

        teacher_keys = evaluation.get("teacher_keys") or []
        if isinstance(teacher_keys, list):
            for teacher_key in teacher_keys:
                if isinstance(teacher_key, str) and teacher_key:
                    evals_by_teacher_key.setdefault(teacher_key, []).append(evaluation)

        course_key = evaluation.get("course_name_norm")
        if not isinstance(course_key, str) or not course_key:
            course_key = evaluation.get("course_name")
        if isinstance(course_key, str) and course_key:
            evals_by_course_key.setdefault(course_key, []).append(evaluation)

    return {
        "teachers_by_key": teachers_by_key,
        "teachers_by_name": teachers_by_name,
        "courses_by_key": courses_by_key,
        "evals_by_id": evals_by_id,
        "evals_by_teacher_key": evals_by_teacher_key,
        "evals_by_course_key": evals_by_course_key,
    }


def load_from_dir(data_dir: Path) -> RatingsData:
    """校验并加载数据目录；任一步失败抛 `RatingsLoadError`。"""
    data_dir = Path(data_dir)
    if not data_dir.is_dir():
        raise RatingsLoadError(f"评价数据目录不存在：{data_dir}")

    manifest = read_manifest(data_dir)
    file_info = manifest["files"]
    counts = manifest["counts"]

    rows_by_file: Dict[str, List[dict]] = {}
    for filename, count_key in JSONL_FILES.items():
        path = data_dir / filename
        if not path.is_file():
            raise RatingsLoadError(f"缺少 {filename}")

        expected_sha = file_info[filename]["sha256"]
        actual_sha = _sha256_file(path)
        if actual_sha.lower() != expected_sha.lower():
            raise RatingsLoadError(f"{filename} sha256 校验失败")

        rows = _read_jsonl(path, filename)
        expected_rows = file_info[filename]["rows"]
        if len(rows) != expected_rows:
            raise RatingsLoadError(
                f"{filename} 行数不一致：manifest {expected_rows}，实际 {len(rows)}"
            )
        if len(rows) != counts[count_key]:
            raise RatingsLoadError(
                f"{filename} 行数与 counts.{count_key} 不一致："
                f"{len(rows)} != {counts[count_key]}"
            )
        rows_by_file[filename] = rows

    index = _build_index(
        rows_by_file["teachers.jsonl"],
        rows_by_file["courses.jsonl"],
        rows_by_file["evaluations.jsonl"],
    )

    return RatingsData(
        manifest=manifest,
        schema_version=manifest["schema_version"],
        generated_at=str(manifest.get("generated_at") or ""),
        source=str(manifest.get("source") or ""),
        counts={key: int(counts[key]) for key in JSONL_FILES.values()},
        teachers=rows_by_file["teachers.jsonl"],
        courses=rows_by_file["courses.jsonl"],
        **index,
    )
