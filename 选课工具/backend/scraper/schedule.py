"""
已有课表爬取器

获取当前用户的已有课程表（已选课程的上课时间）。
使用已验证 API：
- GET .../thisSemesterCurriculum/callback

结果缓存 5 分钟。
"""

import logging
import time
from typing import Dict, List, Optional, Tuple

import httpx

from config import settings
from models.schemas import ScheduleCourse, TimeSlot

logger = logging.getLogger(__name__)

# 缓存: {client_id: (timestamp, courses)}
_cache: Dict[str, Tuple[float, List[ScheduleCourse]]] = {}


def _parse_teaching_time(raw: str) -> List[TimeSlot]:
    """
    上课时间解析与缓存（兜底：当 timeAndPlaceList 为空时使用）。

    输入格式示例：
        "星期一[1-2节]星期二[3-4节]"
        "星期一[1-2节]"
        "星期一[1-2节][3-4节]"

    Returns:
        TimeSlot 列表
    """
    if not raw:
        return []

    slots: List[TimeSlot] = []
    import re

    # 匹配模式：星期一[1-2节] 或 星期一[1-2节][3-4节]
    pattern = re.compile(
        r"(?P<weekday>星期[一二三四五六日]|周[一二三四五六日]?[1-7]?)"
        r"\[(?P<start>\d+)-(?P<end>\d+)节\]"
    )

    weekday_map = {
        "星期一": 1, "星期二": 2, "星期三": 3, "星期四": 4,
        "星期五": 5, "星期六": 6, "星期日": 7,
        "周一": 1, "周二": 2, "周三": 3, "周四": 4,
        "周五": 5, "周六": 6, "周日": 7,
    }

    for match in pattern.finditer(raw):
        wd_text = match.group("weekday")
        start = int(match.group("start"))
        end = int(match.group("end"))

        weekday = weekday_map.get(wd_text, 0)
        if weekday == 0:
            continue

        duration = end - start + 1
        slots.append(TimeSlot(
            weekday=weekday,
            start_period=start,
            duration=duration,
        ))

    return slots


def _parse_teacher(text: str) -> List[str]:
    """解析教师字符串，去除末尾 * 并按分隔符拆分"""
    if not text:
        return []
    # 去除每个教师名末尾的 *
    parts = [t.strip().rstrip("*").strip() for t in text.replace("/", "、").split("、")]
    return [p for p in parts if p]


def _parse_schedule_item_from_api(item: dict) -> Optional[ScheduleCourse]:
    """
    将 thisSemesterCurriculum/callback 返回的单条课程数据解析为 ScheduleCourse

    Args:
        item: dateList[].selectCourseList[] 中的单条课程 dict

    Returns:
        ScheduleCourse 对象，解析失败返回 None
    """
    try:
        inner_id = item.get("id", {}) or {}
        course_code = inner_id.get("coureNumber", "")
        seq_code = inner_id.get("coureSequenceNumber", "")
        name = item.get("courseName", "")

        if not course_code and not name:
            return None

        # 教师信息（允许 None）
        teacher_raw = item.get("attendClassTeacher") or ""
        teachers = _parse_teacher(teacher_raw)

        # 学分（unit 可能为 0，此时尝试从其他字段获取）
        credit = float(item.get("unit", 0) or 0)

        # 课程属性 / 类别 / 状态（允许 None）
        course_property = item.get("coursePropertiesName") or ""
        course_category = item.get("courseCategoryName") or ""
        status = item.get("selectCourseStatusName") or ""

        # 上课时间解析 — 优先 timeAndPlaceList
        time_slots: List[TimeSlot] = []
        campus = ""
        classroom_parts: List[str] = []
        week_desc = ""

        time_list = item.get("timeAndPlaceList") or []
        for tp in time_list:
            weekday = tp.get("classDay") or 0
            start_period = tp.get("classSessions") or 0
            duration = tp.get("continuingSession") or 1
            if weekday and start_period:
                time_slots.append(TimeSlot(
                    weekday=int(weekday),
                    start_period=int(start_period),
                    duration=int(duration),
                ))
            # 校区 / 教室
            cn = tp.get("campusName", "")
            if cn and cn not in campus:
                campus = cn
            bn = tp.get("teachingBuildingName", "")
            rn = tp.get("classroomName", "")
            if bn or rn:
                classroom_parts.append(f"{bn or ''}{rn or ''}")
            # 周次描述
            wd = tp.get("weekDescription", "")
            if wd and not week_desc:
                week_desc = wd

        classroom = " ".join(classroom_parts) if classroom_parts else ""

        # 如果 timeAndPlaceList 为空，回退到纯文本解析
        if not time_slots:
            teaching_time = item.get("teachingTime", "")
            time_slots = _parse_teaching_time(teaching_time)

        return ScheduleCourse(
            course_code=course_code,
            seq_code=seq_code,
            name=name,
            teachers=teachers,
            credit=credit,
            course_property=course_property,
            course_category=course_category,
            status=status,
            time_slots=time_slots,
            campus=campus,
            classroom=classroom,
            week_desc=week_desc,
        )
    except Exception as e:
        logger.warning("Error parsing schedule item: %s | data=%s", e, item)
        return None


async def fetch_user_schedule(
    client: httpx.AsyncClient,
    force_refresh: bool = False,
) -> List[ScheduleCourse]:
    """
    获取当前用户的已有课表。

    调用 GET /student/courseSelect/thisSemesterCurriculum/callback，
    从 dateList[].selectCourseList[] 中提取课程数据。

    Args:
        client: 已登录的 httpx 客户端
        force_refresh: 是否强制刷新缓存

    Returns:
        课表课程列表
    """
    cache_key = str(id(client))

    # 缓存检查
    if not force_refresh and cache_key in _cache:
        timestamp, data = _cache[cache_key]
        if time.time() - timestamp < settings.CACHE_TTL:
            logger.debug("Using cached schedule data")
            return data

    try:
        url = f"{settings.JW_BASE_URL}/student/courseSelect/thisSemesterCurriculum/callback"

        response = await client.get(url)
        response.raise_for_status()
        raw_data = response.json()

        courses: List[ScheduleCourse] = []

        # 从 dateList → selectCourseList 提取课程
        date_list = raw_data.get("dateList") or []
        for date_entry in date_list:
            select_list = date_entry.get("selectCourseList") or []
            for item in select_list:
                try:
                    course = _parse_schedule_item_from_api(item)
                    if course:
                        courses.append(course)
                except Exception as e:
                    logger.warning(
                        "Failed to parse schedule item: %s | course_code=%s, name=%s",
                        e,
                        item.get("id", {}).get("coureNumber", "?"),
                        item.get("courseName", "?"),
                    )

        # 更新缓存
        _cache[cache_key] = (time.time(), courses)
        logger.info("Fetched %d schedule courses", len(courses))
        return courses

    except httpx.TimeoutException:
        logger.error("Timeout fetching schedule")
        raise
    except httpx.HTTPStatusError as e:
        logger.error("HTTP error fetching schedule: %s", e)
        raise
    except Exception as e:
        logger.error("Unexpected error fetching schedule: %s", e)
        raise
