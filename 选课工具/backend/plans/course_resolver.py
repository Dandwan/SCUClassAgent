"""
课程解析

把可选课程目录 / 真实课表中的课程转换为 PlanItem，并为加课请求定位课程。
只复用既有 scraper 与教务会话客户端，不新增网络请求方式。
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import List, Optional

import httpx

from models.schemas import CourseInfo, PlanItem, ScheduleCourse
from plans.weeks import parse_weeks
from scraper.courses import fetch_available_courses
from scraper.schedule import fetch_user_schedule

logger = logging.getLogger(__name__)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _weeks_of(week_desc: str) -> List[int]:
    weeks, _ok = parse_weeks(week_desc)
    return weeks


def course_to_item(course: CourseInfo) -> PlanItem:
    """CourseInfo（可选课程目录）→ PlanItem，来源记为 catalog。"""
    return PlanItem(
        course_code=course.course_code,
        seq_code=course.seq_code,
        name=course.name,
        teachers=list(course.teachers),
        credit=course.credit,
        time_slots=list(course.time_slots),
        campus=course.campus,
        classroom=course.classroom,
        department=course.department,
        course_category=course.course_category,
        course_category2=course.course_category2,
        restriction=course.restriction,
        selection_mode=course.selection_mode,
        week_desc=course.week_desc,
        weeks=_weeks_of(course.week_desc),
        capacity=course.capacity,
        enrolled=course.enrolled,
        remaining=course.remaining,
        source="catalog",
        snapshot_at=_now_iso(),
        prefab=False,
    )


def schedule_course_to_item(course: ScheduleCourse) -> PlanItem:
    """ScheduleCourse（真实课表）→ PlanItem，容量字段置 0。

    课程属性含「必修」的课程默认视为预制课程：新建计划从课表预置时
    只带入预制项；「当前课表」预置则保留全部课程（仅做标记）。
    """
    return PlanItem(
        course_code=course.course_code,
        seq_code=course.seq_code,
        name=course.name,
        teachers=list(course.teachers),
        credit=course.credit,
        time_slots=list(course.time_slots),
        campus=course.campus,
        classroom=course.classroom,
        department="",
        course_property=course.course_property,
        restriction="",
        selection_mode="",
        week_desc=course.week_desc,
        weeks=_weeks_of(course.week_desc),
        capacity=0,
        enrolled=0,
        remaining=0,
        source="schedule",
        snapshot_at=_now_iso(),
        prefab="必修" in (course.course_property or ""),
    )


async def schedule_items(client: httpx.AsyncClient) -> List[PlanItem]:
    """获取真实课表并转换为 PlanItem 列表。"""
    courses = await fetch_user_schedule(client)
    return [schedule_course_to_item(c) for c in courses]


async def resolve_plan_item(
    client: httpx.AsyncClient,
    course_code: str,
    seq_code: str,
) -> Optional[PlanItem]:
    """
    为加课请求定位课程。

    先匹配自由选课目录（mode="free"），再匹配当前真实课表；
    命中后转换为 PlanItem，均未命中返回 None。
    """
    courses = await fetch_available_courses(client, mode="free")
    for course in courses:
        if course.course_code == course_code and course.seq_code == seq_code:
            return course_to_item(course)

    schedule = await fetch_user_schedule(client)
    for course in schedule:
        if course.course_code == course_code and course.seq_code == seq_code:
            return schedule_course_to_item(course)

    logger.info("Course not resolved: %s_%s", course_code, seq_code)
    return None
