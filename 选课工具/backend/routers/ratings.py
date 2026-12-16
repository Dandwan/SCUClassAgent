"""教师评价数据 API（任务 010 s7–s8）。

端点：

- `GET /ratings/status` — 是否启用、数据版本、统计与导入时间。
- `POST /ratings/import` — multipart 上传 zip，校验并原子安装。
- `POST /ratings/toggle` — body `{"enabled": true}`。
- `DELETE /ratings/data` — 删除本机导入的数据。
- `GET /ratings/teachers?q=&limit=&offset=` — 教师搜索。
- `GET /ratings/teachers/detail?key=&limit=&offset=` — 教师档案 + 评价分页。
- `GET /ratings/courses?q=&limit=&offset=` — 课程搜索。
- `GET /ratings/courses/detail?key=&limit=&offset=` — 课程档案 + 评价分页。
- `POST /ratings/resolve` — 单条课程匹配（返回摘要与方法，不含明细）。
- `POST /ratings/resolve-batch` — 课程列表页批量匹配。

`key` 含 `|`，统一走查询参数。响应统一 `{success, data, error}`；评价数据未启用或
无数据时搜索返回空列表、匹配返回 `matched=false`，不抛异常。不返回原始文件、本机
路径或评价者身份。
"""

import logging
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, File, UploadFile
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from config import settings
from models.schemas import (
    CourseRatingDetail,
    CourseRatingSummary,
    CourseRatingTeacher,
    RatingEvaluation,
    RatingEvaluationPage,
    RatingsCourseSearchResult,
    RatingsDistributions,
    RatingsMatchInfo,
    RatingsResolveBatchItemResult,
    RatingsResolveBatchRequest,
    RatingsResolveBatchResult,
    RatingsResolveRequest,
    RatingsResolved,
    RatingsStatus,
    RatingsTeacherSearchResult,
    RatingsToggleRequest,
    TeacherRatingCourse,
    TeacherRatingDetail,
    TeacherRatingSummary,
)
from ratings import matcher
from ratings.normalize import norm_course_name
from ratings.store import RatingsImportError, get_store

logger = logging.getLogger(__name__)
router = APIRouter()

store = get_store()

_UPLOAD_CHUNK = 1024 * 1024
_MAX_LIMIT = 100
_DEFAULT_LIMIT = 20


def _error(status_code: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"success": False, "error": message},
    )


def _ok(data) -> dict:
    if hasattr(data, "model_dump"):
        data = data.model_dump()
    return {"success": True, "data": data}


def _ok_status(status: dict) -> dict:
    return _ok(RatingsStatus(**status))


def _page_args(limit: int, offset: int) -> Tuple[int, int]:
    return (
        max(1, min(int(limit), _MAX_LIMIT)),
        max(0, int(offset)),
    )


def _int(value, default: int = 0) -> int:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return default


def _stats(profile: dict) -> dict:
    stats = profile.get("stats")
    return stats if isinstance(stats, dict) else {}


def _distributions(stats: dict) -> RatingsDistributions:
    return RatingsDistributions(
        rate_dist=stats.get("rate_dist") or {},
        check_dist=stats.get("check_dist") or {},
        score_dist=stats.get("score_dist") or {},
        exam_dist=stats.get("exam_dist") or {},
    )


def _teacher_summary(profile: dict) -> TeacherRatingSummary:
    stats = _stats(profile)
    course_count = stats.get("course_count")
    if not isinstance(course_count, int) or isinstance(course_count, bool):
        course_count = len(profile.get("course_ids") or [])
    return TeacherRatingSummary(
        key=str(profile.get("key") or ""),
        name=str(profile.get("name") or ""),
        college=str(profile.get("college") or ""),
        same_name_group=str(profile.get("same_name_group") or ""),
        avg_rate=stats.get("avg_rate"),
        evaluation_count=_int(
            stats.get("evaluation_count"),
            len(profile.get("evaluation_ids") or []),
        ),
        course_count=course_count,
        check_dist=stats.get("check_dist") or {},
        score_dist=stats.get("score_dist") or {},
        exam_dist=stats.get("exam_dist") or {},
    )


def _course_summary(profile: dict) -> CourseRatingSummary:
    stats = _stats(profile)
    return CourseRatingSummary(
        key=str(profile.get("key") or ""),
        display_name=str(profile.get("display_name") or ""),
        avg_rate=stats.get("avg_rate"),
        evaluation_count=_int(
            stats.get("evaluation_count"),
            len(profile.get("evaluation_ids") or []),
        ),
        course_count=_int(stats.get("course_count"), len(profile.get("course_ids") or [])),
        teacher_count=len(profile.get("teachers") or []),
    )


def _evaluation_item(evaluation: dict) -> RatingEvaluation:
    return RatingEvaluation(
        id=str(evaluation.get("id") or ""),
        course_id=str(evaluation.get("course_id") or ""),
        course_name=str(evaluation.get("course_name") or ""),
        rate=evaluation.get("rate"),
        check_probability=evaluation.get("check_probability"),
        score=evaluation.get("score"),
        exam_method=evaluation.get("exam_method"),
        description=str(evaluation.get("description") or ""),
        created_at=evaluation.get("created_at"),
        joint_course=bool(evaluation.get("joint_course")),
    )


def _evaluation_page(
    evaluations: List[dict], limit: int, offset: int
) -> RatingEvaluationPage:
    ordered = sorted(
        evaluations,
        key=lambda item: (
            str(item.get("created_at") or ""),
            str(item.get("id") or ""),
        ),
        reverse=True,
    )
    window = ordered[offset : offset + limit]
    return RatingEvaluationPage(
        items=[_evaluation_item(item) for item in window],
        total=len(ordered),
        limit=limit,
        offset=offset,
    )


def _resolved_payload(result: matcher.MatchResult) -> dict:
    payload = RatingsResolved(
        matched=result.matched,
        teacher=(
            _teacher_summary(result.teacher)
            if result.teacher is not None
            else None
        ),
        course=(
            _course_summary(result.course)
            if result.course is not None
            else None
        ),
        match=RatingsMatchInfo(
            teacher_method=result.teacher_method,
            course_method=result.course_method,
        ),
    )
    return payload.model_dump()


@router.get("/ratings/status")
async def ratings_status():
    status = await run_in_threadpool(store.status)
    return _ok_status(status)


@router.post("/ratings/import")
async def import_ratings(file: Optional[UploadFile] = File(None)):
    if file is None:
        return _error(400, "缺少上传文件")

    max_bytes = max(0, int(settings.RATINGS_MAX_ZIP_MB)) * 1024 * 1024
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            chunk = await file.read(_UPLOAD_CHUNK)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                return _error(
                    413,
                    f"zip 超过大小限制（{settings.RATINGS_MAX_ZIP_MB} MB）",
                )
            chunks.append(chunk)
    finally:
        await file.close()

    if total == 0:
        return _error(400, "上传文件为空")

    try:
        status = await run_in_threadpool(store.import_zip, b"".join(chunks))
    except RatingsImportError as exc:
        return _error(400, str(exc))
    return _ok_status(status)


@router.post("/ratings/toggle")
async def toggle_ratings(body: RatingsToggleRequest):
    try:
        status = await run_in_threadpool(store.set_enabled, body.enabled)
    except RatingsImportError as exc:
        return _error(400, str(exc))
    return _ok_status(status)


@router.delete("/ratings/data")
async def delete_ratings():
    status = await run_in_threadpool(store.delete)
    return _ok_status(status)


# ── 搜索 ─────────────────────────────────────────────────────


def _teacher_matches(profile: dict, needle: str) -> bool:
    if not needle:
        return True
    fields = [
        profile.get("name"),
        profile.get("college"),
        profile.get("same_name_group"),
    ]
    aliases = profile.get("aliases")
    if isinstance(aliases, list):
        fields.extend(aliases)
    return any(
        needle in str(field).casefold()
        for field in fields
        if isinstance(field, str) and field
    )


def _course_matches(profile: dict, needle: str, needle_norm: str) -> bool:
    if not needle:
        return True
    key = str(profile.get("key") or "")
    if needle_norm and needle_norm in key:
        return True
    for field in ("display_name", "base_name"):
        value = str(profile.get(field) or "").casefold()
        if value and needle in value:
            return True
    return False


@router.get("/ratings/teachers")
async def search_teachers(q: str = "", limit: int = _DEFAULT_LIMIT, offset: int = 0):
    limit, offset = _page_args(limit, offset)
    data = await run_in_threadpool(store.get_data)
    if data is None:
        return _ok(
            RatingsTeacherSearchResult(limit=limit, offset=offset)
        )

    needle = q.strip().casefold()
    matched = [
        profile
        for profile in data.teachers
        if _teacher_matches(profile, needle)
    ]
    matched.sort(
        key=lambda profile: (
            -_int(_stats(profile).get("evaluation_count")),
            str(profile.get("name") or ""),
            str(profile.get("key") or ""),
        )
    )
    page = matched[offset : offset + limit]
    result = RatingsTeacherSearchResult(
        items=[_teacher_summary(profile) for profile in page],
        total=len(matched),
        limit=limit,
        offset=offset,
    )
    return _ok(result)


@router.get("/ratings/courses")
async def search_courses(q: str = "", limit: int = _DEFAULT_LIMIT, offset: int = 0):
    limit, offset = _page_args(limit, offset)
    data = await run_in_threadpool(store.get_data)
    if data is None:
        return _ok(
            RatingsCourseSearchResult(limit=limit, offset=offset)
        )

    needle = q.strip().casefold()
    needle_norm = norm_course_name(q.strip())
    matched = [
        profile
        for profile in data.courses
        if _course_matches(profile, needle, needle_norm)
    ]
    matched.sort(
        key=lambda profile: (
            -_int(_stats(profile).get("evaluation_count")),
            str(profile.get("key") or ""),
        )
    )
    page = matched[offset : offset + limit]
    result = RatingsCourseSearchResult(
        items=[_course_summary(profile) for profile in page],
        total=len(matched),
        limit=limit,
        offset=offset,
    )
    return _ok(result)


# ── 详情 ─────────────────────────────────────────────────────


def _profile_evaluations(data, profile: dict, index: Optional[Dict[str, List[dict]]]) -> List[dict]:
    ids = profile.get("evaluation_ids")
    if isinstance(ids, list) and ids:
        resolved = [
            data.evals_by_id[evaluation_id]
            for evaluation_id in ids
            if isinstance(evaluation_id, str)
            and evaluation_id in data.evals_by_id
        ]
        if resolved:
            return resolved
    if index:
        key = profile.get("key")
        if isinstance(key, str):
            return list(index.get(key) or [])
    return []


@router.get("/ratings/teachers/detail")
async def teacher_rating_detail(
    key: str, limit: int = _DEFAULT_LIMIT, offset: int = 0
):
    limit, offset = _page_args(limit, offset)
    data = await run_in_threadpool(store.get_data)
    if data is None:
        return _error(404, "评价数据未启用")
    profile = data.teachers_by_key.get(key)
    if profile is None:
        return _error(404, "未找到该教师")

    stats = _stats(profile)
    evaluations = _profile_evaluations(
        data, profile, data.evals_by_teacher_key
    )
    courses = [
        TeacherRatingCourse(
            id=str(course.get("id") or ""),
            name=str(course.get("name") or ""),
            campus=str(course.get("campus") or ""),
            category=course.get("category"),
            rate=course.get("rate"),
        )
        for course in (profile.get("courses") or [])
        if isinstance(course, dict)
    ]
    detail = TeacherRatingDetail(
        key=str(profile.get("key") or ""),
        name=str(profile.get("name") or ""),
        college=str(profile.get("college") or ""),
        same_name_group=str(profile.get("same_name_group") or ""),
        aliases=[
            str(alias)
            for alias in (profile.get("aliases") or [])
            if isinstance(alias, str)
        ],
        avg_rate=stats.get("avg_rate"),
        evaluation_count=_int(stats.get("evaluation_count"), len(evaluations)),
        course_count=_int(stats.get("course_count"), len(courses)),
        stats=_distributions(stats),
        courses=courses,
        evaluations=_evaluation_page(evaluations, limit, offset),
    )
    return _ok(detail)


@router.get("/ratings/courses/detail")
async def course_rating_detail(
    key: str, limit: int = _DEFAULT_LIMIT, offset: int = 0
):
    limit, offset = _page_args(limit, offset)
    data = await run_in_threadpool(store.get_data)
    if data is None:
        return _error(404, "评价数据未启用")
    profile = data.courses_by_key.get(key)
    if profile is None:
        return _error(404, "未找到该课程")

    stats = _stats(profile)
    evaluations = _profile_evaluations(
        data, profile, data.evals_by_course_key
    )
    teachers = [
        CourseRatingTeacher(
            key=str(teacher.get("key") or ""),
            name=str(teacher.get("name") or ""),
            college=str(teacher.get("college") or ""),
        )
        for teacher in (profile.get("teachers") or [])
        if isinstance(teacher, dict)
    ]
    detail = CourseRatingDetail(
        key=str(profile.get("key") or ""),
        display_name=str(profile.get("display_name") or ""),
        base_name=str(profile.get("base_name") or ""),
        course_count=_int(stats.get("course_count"), len(profile.get("course_ids") or [])),
        teacher_count=len(teachers),
        teachers=teachers,
        campuses=[
            str(campus)
            for campus in (profile.get("campuses") or [])
            if isinstance(campus, str)
        ],
        categories=[
            category
            for category in (profile.get("categories") or [])
            if isinstance(category, int) and not isinstance(category, bool)
        ],
        avg_rate=stats.get("avg_rate"),
        evaluation_count=_int(stats.get("evaluation_count"), len(evaluations)),
        stats=_distributions(stats),
        evaluations=_evaluation_page(evaluations, limit, offset),
    )
    return _ok(detail)


# ── 匹配 ─────────────────────────────────────────────────────


@router.post("/ratings/resolve")
async def resolve_rating(body: RatingsResolveRequest):
    data = await run_in_threadpool(store.get_data)
    result = matcher.resolve(
        data, body.course_name, body.teacher, body.department
    )
    return _ok(_resolved_payload(result))


@router.post("/ratings/resolve-batch")
async def resolve_ratings_batch(body: RatingsResolveBatchRequest):
    data = await run_in_threadpool(store.get_data)
    results: List[RatingsResolveBatchItemResult] = []
    for item in body.items:
        result = matcher.resolve(
            data, item.course_name, item.teacher, item.department
        )
        results.append(
            RatingsResolveBatchItemResult(
                course_code=item.course_code,
                seq_code=item.seq_code,
                **_resolved_payload(result),
            )
        )
    return _ok(RatingsResolveBatchResult(items=results))
