"""选课课程到评价库教师/课程档案的匹配（任务 010 s8）。

严格按 `teacher-rating/docs/integration-proposal.md` 第 6 节实现：

1. 归一化课名 `norm_course_name`；
2. 拆分并归一化教师名，过滤占位名（外聘N 等）；
3. 教务院系简称经 `CACHE_DEPT_TO_STD` 映射为标准学院；
4. 教师匹配：`姓名|学院` 精确 → 同名档案唯一采用 → 同名多档优先同学院，
   否则取评价数最多；
5. 课程匹配：归一化课名精确 → 去 `体育-\\d+` 前缀 → 教师课程列表
   归一化相等 / 互相包含（长度差受限）→ 教师匹配后 difflib 相似度 ≥ 0.9。

不引入去掉所有括号等高风险规则，避免误配。数据未启用时由调用方传入 `None`，
本模块不读磁盘、不访问网络。
"""

from __future__ import annotations

import difflib
import re
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from ratings.loader import RatingsData
from ratings.normalize import (
    CACHE_DEPT_TO_STD,
    norm_course_name,
    normalize_name,
    split_teachers,
)

# 占位教师名（不进入评价档案）。与 build_profiles.py 的 PLACEHOLDER_RE 一致。
PLACEHOLDER_RE = re.compile(r"^(外聘|兼职|待定|教室申请|无教师)")

# 课程名为 `体育-2篮球` 形式时，去掉前缀后的部分才是评价库课名。
_SPORTS_PREFIX_RE = re.compile(r"^体育-\d+")

# 互相包含匹配允许的最大长度差；超过视为不同课程，避免「大学英语-2」误配。
_CONTAIN_MAX_LEN_DIFF = 4

# 教师匹配成功后的模糊相似度下限。
_FUZZY_MIN_RATIO = 0.9

# 教师匹配方法。
TEACHER_METHOD_EXACT = "exact"
TEACHER_METHOD_NAME = "name"

# 课程匹配方法。
COURSE_METHOD_EXACT = "exact"
COURSE_METHOD_STRIP = "strip"
COURSE_METHOD_TEACHER_EXACT = "teacher-exact"
COURSE_METHOD_TEACHER_CONTAIN = "teacher-contain"
COURSE_METHOD_FUZZY = "fuzzy"


@dataclass(frozen=True)
class MatchResult:
    """单条课程的匹配结果；`teacher` / `course` 均可为 `None`。"""

    teacher: Optional[dict]
    teacher_method: Optional[str]
    course: Optional[dict]
    course_method: Optional[str]

    @property
    def matched(self) -> bool:
        return self.teacher is not None or self.course is not None


def is_placeholder(name: str) -> bool:
    """是否为占位教师名（外聘 / 兼职 / 待定 / 教室申请 / 无教师 开头）。"""
    return bool(PLACEHOLDER_RE.match(name))


def parse_teacher_names(raw) -> List[str]:
    """把教师串（字符串或列表）拆成去重后的归一化姓名，过滤占位名。"""
    if isinstance(raw, str):
        raws: Sequence[str] = [raw]
    elif isinstance(raw, (list, tuple)):
        raws = [item for item in raw if isinstance(item, str)]
    else:
        raws = []

    names: List[str] = []
    seen = set()
    for item in raws:
        tokens, _ = split_teachers(item)
        for token in tokens:
            name = normalize_name(token)
            if not name or is_placeholder(name) or name in seen:
                continue
            seen.add(name)
            names.append(name)
    return names


def _evaluation_count(profile: dict) -> int:
    stats = profile.get("stats") or {}
    count = stats.get("evaluation_count")
    if isinstance(count, int) and not isinstance(count, bool):
        return count
    ids = profile.get("evaluation_ids") or []
    return len(ids) if isinstance(ids, list) else 0


def _standard_college(department: str) -> Optional[str]:
    if not isinstance(department, str):
        return None
    return CACHE_DEPT_TO_STD.get(department.strip())


def match_teacher(
    data: RatingsData, raw_teachers, department: str
) -> Tuple[Optional[dict], Optional[str]]:
    """匹配教师档案，返回 `(profile, method)`；无匹配返回 `(None, None)`。

    method：

    - `exact`：`姓名|学院` 命中；
    - `name`：按同名档案唯一、同学院优先或评价数最多消歧。
    """
    std = _standard_college(department)
    for name in parse_teacher_names(raw_teachers):
        if std:
            profile = data.teachers_by_key.get(f"{name}|{std}")
            if profile is not None:
                return profile, TEACHER_METHOD_EXACT

        candidates = data.teachers_by_name.get(name) or []
        if not candidates:
            continue
        if len(candidates) == 1:
            return candidates[0], TEACHER_METHOD_NAME

        if std:
            same_college = [
                profile
                for profile in candidates
                if profile.get("college") == std
            ]
            if same_college:
                return max(
                    same_college,
                    key=lambda p: (_evaluation_count(p), p.get("key", "")),
                ), TEACHER_METHOD_NAME

        return max(
            candidates,
            key=lambda p: (_evaluation_count(p), p.get("key", "")),
        ), TEACHER_METHOD_NAME
    return None, None


def _teacher_course_entries(
    data: RatingsData, teacher: dict
) -> List[Tuple[str, Optional[dict]]]:
    """返回教师课程列表的 `(归一化课名, 课程档案或 None)`，按课名去重。"""
    entries: List[Tuple[str, Optional[dict]]] = []
    seen = set()

    for course in teacher.get("courses") or []:
        if not isinstance(course, dict):
            continue
        name = course.get("name")
        if not isinstance(name, str) or not name:
            continue
        normalized = norm_course_name(name)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        entries.append((normalized, data.courses_by_key.get(normalized)))

    if entries:
        return entries

    # 兼容只有 course_ids、没有 courses 明细的档案：用课程档案反查课名。
    course_ids = {
        course_id
        for course_id in (teacher.get("course_ids") or [])
        if isinstance(course_id, str)
    }
    if not course_ids:
        return entries
    for profile in data.courses_by_key.values():
        ids = set(profile.get("course_ids") or [])
        if not course_ids & ids:
            continue
        key = profile.get("key")
        if isinstance(key, str) and key not in seen:
            seen.add(key)
            entries.append((key, profile))
    return entries


def _contain_match(left: str, right: str) -> bool:
    if left == right:
        return False
    if left in right or right in left:
        return abs(len(left) - len(right)) <= _CONTAIN_MAX_LEN_DIFF
    return False


def match_course(
    data: RatingsData,
    course_name: str,
    teacher: Optional[dict],
) -> Tuple[Optional[dict], Optional[str]]:
    """匹配课程档案，返回 `(profile, method)`；无匹配返回 `(None, None)`。

    method：`exact` / `strip` / `teacher-exact` / `teacher-contain` / `fuzzy`。
    `fuzzy` 仅在教师已匹配时允许。
    """
    if not isinstance(course_name, str):
        return None, None
    normalized = norm_course_name(course_name)
    if not normalized:
        return None, None

    profile = data.courses_by_key.get(normalized)
    if profile is not None:
        return profile, COURSE_METHOD_EXACT

    stripped = _SPORTS_PREFIX_RE.sub("", normalized)
    if stripped != normalized:
        profile = data.courses_by_key.get(stripped)
        if profile is not None:
            return profile, COURSE_METHOD_STRIP

    if teacher is None:
        return None, None

    entries = _teacher_course_entries(data, teacher)

    for name, candidate in entries:
        if name == normalized and candidate is not None:
            return candidate, COURSE_METHOD_TEACHER_EXACT

    for name, candidate in entries:
        if candidate is not None and _contain_match(normalized, name):
            return candidate, COURSE_METHOD_TEACHER_CONTAIN

    best_ratio = 0.0
    best: Optional[dict] = None
    for name, candidate in entries:
        if candidate is None:
            continue
        ratio = difflib.SequenceMatcher(None, normalized, name).ratio()
        if ratio > best_ratio:
            best_ratio = ratio
            best = candidate
    if best is not None and best_ratio >= _FUZZY_MIN_RATIO:
        return best, COURSE_METHOD_FUZZY

    return None, None


def resolve(
    data: Optional[RatingsData],
    course_name: str,
    teacher: str,
    department: str = "",
) -> MatchResult:
    """匹配单条选课课程；`data` 为 `None`（未启用/无数据）时返回空结果。"""
    if data is None:
        return MatchResult(None, None, None, None)

    teacher_profile, teacher_method = match_teacher(data, teacher, department)
    course_profile, course_method = match_course(
        data, course_name, teacher_profile
    )
    return MatchResult(
        teacher=teacher_profile,
        teacher_method=teacher_method,
        course=course_profile,
        course_method=course_method,
    )
