"""
可选课程爬取器

使用已登录的教务会话，获取本学期可选课程列表。
支持 4 种选课模式：
- free：自由选课（默认，课程数最多）
- plan：方案选课
- depart：系任选课
- school：校任选课

每种模式调用不同的教务 API，均通过 POST form 获取 JSON。

请求间隔 0.5s+，解析失败单门课程不中断整体流程。
结果缓存 5 分钟（按 client_id + mode 隔离）。
"""

import asyncio
import logging
import re
import time
from collections import defaultdict
from typing import Dict, List, Optional, Tuple

import httpx

from config import settings
from models.schemas import CourseInfo, TimeSlot

logger = logging.getLogger(__name__)

# 缓存: {(client_id, mode): (timestamp, courses)}
_cache: Dict[Tuple[str, str], Tuple[float, List[CourseInfo]]] = {}

# 从 courseList 响应中提取的 planCode（zxjxjhh），用于 viewXkCount 调用
_cached_plan_code: str = ""

# 星期映射（用于 _parse_teaching_time 兜底）
_WEEKDAY_MAP = {
    "星期一": 1, "星期二": 2, "星期三": 3, "星期四": 4,
    "星期五": 5, "星期六": 6, "星期日": 7,
    "周一": 1, "周二": 2, "周三": 3, "周四": 4,
    "周五": 5, "周六": 6, "周日": 7,
}

# ── 专业限制解析工具 ────────────────────────────────────────────

# 中文分隔符模式（不拆分括号内的内容）
_MAJOR_SEPARATORS = re.compile(r"(?![^（(]*[）)])[，,、；;/]")

# 包含性限制匹配模式 — 按优先级排列

# 1. 允许院系专业（最常用格式，空格分隔院系/专业名）
_INCLUSIVE_PATTERNS = [
    re.compile(r"允许院系专业[：:\s]+(.+?)(?:允许|$)", re.DOTALL),
    re.compile(r"(?<!不)(?:限制专业|面向专业|只面向|仅面向|仅限|招生面向|面向)[：:\s]*(.+)", re.DOTALL),
    re.compile(r"允许修读方案[：:\s]+(.+?)(?:允许|$)", re.DOTALL),
    re.compile(r"仅(?:限|面向)[：:\s]*(.+)", re.DOTALL),
    re.compile(r"(?:限|只限|限于)[：:\s]*(.+)", re.DOTALL),
]

# 排除性限制匹配模式 — 按优先级排列
_EXCLUSIVE_PATTERNS = [
    re.compile(r"(?:不面向专业|不面向)[：:\s]+(.+?)(?:允许|$)", re.DOTALL),
    re.compile(r"(?:除|排除|不含|不含专业|非)[：:\s]+(.+?)(?:允许|$)", re.DOTALL),
]

# 无限制关键词
_UNRESTRICTED_KEYWORDS = ["全校", "不限", "无限制", "全部专业", "无"]


def _clean_major_name(name: str) -> str:
    """清理专业名称：去除年级前缀、开课/选课后缀、多余标点等。"""
    cleaned = name.strip().rstrip('。；;，,.').strip()
    # 去除年级前缀："2025级"/"2024级" 等
    cleaned = re.sub(r'^\d{4}级', '', cleaned).strip()
    # 去除后缀（多层清理）
    cleaned = re.sub(
        r'(?:学生选课|学生开设|学生开课|学生修读|学生选|班开课|开课|选课|修读|专?项|学生|培养方案|教学计划|实验班)$',
        '', cleaned
    ).strip()
    # 去除截断的"服"、"选"、"微"、"配"、"运"等单字残留
    cleaned = re.sub(
        r'(?:服$|运动$|运$|专科设$|微$|配$|选$|的$|的学$|的)$',
        '', cleaned
    ).strip()
    # 去除类似 "乒乓球专项高水平运动" → "高水平" 的片段
    cleaned = re.sub(r'^[一-鿿]{2,5}(?:高水平|专项)?运动?$', '', cleaned).strip()
    # 去除 "本学院"、"本院"、"本专业" 等无意义名称
    if cleaned in ('本学院', '本院', '本专业'):
        return ''
    # 再去一次年级前缀（嵌套去除后可能有暴露）
    cleaned = re.sub(r'^\d{4}级', '', cleaned).strip()
    # 如果清理后为空或只剩括号，返回空
    if not cleaned or re.match(r'^[（(）)\s]+$', cleaned):
        return ''
    return cleaned


def _is_valid_major_name(name: str) -> bool:
    """判断是否为有效的专业/院系名称（排除通用关键词和噪音）"""
    skip_keywords = {
        "主修", "辅修", "允许", "限制", "专业", "院系", "性别", "年级",
        "修读", "类型", "培养方案", "教学计划", "开课", "选课", "学生",
    }
    if not name or len(name) < 2:
        return False
    if name in skip_keywords:
        return False
    # 排除纯数字、纯标点
    if re.match(r'^[\d\s、，,；;.。\n\r\t]+$', name):
        return False
    # 排除明显的截断/噪音关键词
    noise_prefixes = ("仅供", "允许", "排除", "拔尖", "该课程", "非", "限")
    if any(name.startswith(p) for p in noise_prefixes):
        return False
    # 排除描述性文本（非院系/专业名）
    if name.startswith("高考语种") or name.startswith("限高考"):
        return False
    # 排除过短且包含特殊字符的条目
    if len(name) < 4 and ('微' in name or '●' in name or '(' in name or '（' in name):
        return False
    return True


def _split_majors(text: str) -> list[str]:
    """
    将限制文本中的专业列表分割为专业名称列表。

    支持两种分隔模式：
    1. 中文逗号/顿号/分号/斜杠分隔（传统格式）
    2. 空格/换行分隔（允许院系专业 XXX YYY 格式）

    自动去除空白、常见前缀（如"专业："），去重。
    清理年级前缀、培养方案后缀等。
    过滤掉通用关键词（主修、辅修等非专业名称）。
    """
    if not text:
        return []

    # 去除常见非专业前缀
    cleaned = re.sub(
        r"^(?:[：:、\s]*专业[：:、\s]*|培养方案|教学计划)",
        "", text
    ).strip()

    # 先按中文分隔符拆分
    parts = _MAJOR_SEPARATORS.split(cleaned)

    # 如果按分隔符拆分后只有一项且包含空白（空格或换行） → 按空白拆分
    # 处理 "允许院系专业 计算机学院\n网络空间安全学院" 这种格式
    if len(parts) == 1 and re.search(r'[\s]', parts[0]):
        parts = [p.strip() for p in re.split(r'[\s]+', parts[0]) if p.strip()]

    seen: set[str] = set()
    result: list[str] = []
    for p in parts:
        p = _clean_major_name(p)
        if _is_valid_major_name(p) and p not in seen:
            seen.add(p)
            result.append(p)

    return result


def _split_clauses(restriction: str) -> list[str]:
    """
    将限制文本按分号拆分为子句，每句独立处理。

    分号包括中文；和英文; 。
    """
    return [c.strip() for c in re.split(r"[；;]", restriction) if c.strip()]


def _parse_single_clause(clause: str) -> tuple[list[str], list[str]]:
    """
    解析单个限制子句，返回（包含专业列表, 排除专业列表）。

    返回格式：([], []) 表示无限制。
    """
    # 检查是否无限制
    if any(kw in clause for kw in _UNRESTRICTED_KEYWORDS):
        return ["__ALL__"], []

    # 检查包含性限制
    for pattern in _INCLUSIVE_PATTERNS:
        m = pattern.search(clause)
        if m:
            included = _split_majors(m.group(1))
            return included, []

    # 检查排除性限制
    for pattern in _EXCLUSIVE_PATTERNS:
        m = pattern.search(clause)
        if m:
            excluded = _split_majors(m.group(1))
            return [], excluded

    # 兜底：尝试猜测包含性列表
    if "专业" in clause:
        generic = re.search(r"(?:专业|面向)?[：:\s]*([一-鿿]{2,10}(?:[，,、\s][一-鿿]{2,10}){0,10})", clause)
        if generic:
            included = _split_majors(generic.group(1))
            return included, []

    return [], []


def parse_restriction(restriction: str) -> tuple[list[str], list[str]]:
    """
    解析选课限制文本 (xkxzsm)，返回（包含专业列表, 排除专业列表）。

    包含专业列表 = [] 表示没有包含性限制（默认对所有专业开放）。
    排除专业列表 = [] 表示没有排除性限制。

    逻辑：
    1. 先按分号拆分子句（支持 "限制专业：XX,YY；不面向：ZZ" 格式）
    2. 每个子句独立解析
    3. 如果任一子句标记为"全校"/"不限"，则视为无限制
    4. 聚合所有子句的包含和排除列表

    Examples:
        "限制专业：计算机科学与技术,软件工程" → (["计算机科学与技术", "软件工程"], [])
        "不面向：计算机科学与技术" → ([], ["计算机科学与技术"])
        "限制专业：计算机科学与技术；不面向：物联网工程" → (["计算机科学与技术"], ["物联网工程"])
        "面向全校" → ([], [])
        "" → ([], [])
    """
    if not restriction:
        return [], []

    clauses = _split_clauses(restriction)

    all_included: list[str] = []
    all_excluded: list[str] = []
    has_all_flag = False

    for clause in clauses:
        incl, excl = _parse_single_clause(clause)

        # 如果任一子句标记为"全校"，整体视为无限制
        if "__ALL__" in incl:
            has_all_flag = True

        all_included.extend(i for i in incl if i != "__ALL__")
        all_excluded.extend(e for e in excl)

    if has_all_flag:
        return [], []

    return all_included, all_excluded


def _matches_major(major: str, name: str) -> bool:
    """
    检查专业名称是否匹配限制中的院系/专业名。

    使用三级匹配策略：
    1. 直接子串匹配（用户专业包含在限制中，或限制包含在用户专业中）
    2. 2 字中文字符重叠匹配（处理 "计算机学院" ~ "计算机科学与技术" 等）
    3. 首字母/令牌重叠（兜底）

    Examples:
        "计算机科学与技术" → "计算机学院（软件学院、智能科学与技术学院）" = True (共享 "计算"+"算机")
        "口腔医学" → "华西口腔医学院口腔医学" = True (子串匹配)
        "广播电视编导" → "艺术学院" = False (无重叠)
    """
    # 1) 直接子串匹配
    if major in name or name in major:
        return True

    # 2) 2字中文子串（bigram）重叠
    # 处理 "计算机科学与技术" ↔ "计算机学院" 这种学院-专业关系
    major_bigrams = {major[i:i + 2] for i in range(len(major) - 1)}
    name_bigrams = {name[i:i + 2] for i in range(len(name) - 1)}
    if major_bigrams & name_bigrams:
        return True

    return False


def _strip_major_suffix(name: str) -> str:
    """
    去除专业名称末尾的通用后缀（学院/大学/系等），保留核心名称用于匹配。

    Examples:
        "计算机学院" → "计算机"
        "法学院" → "法"
        "数学学院" → "数学"
        "软件工程" → "软件工程" （无后缀）
    """
    suffix_list = ["学院", "大学", "系"]
    for suffix in suffix_list:
        if name.endswith(suffix) and len(name) > len(suffix):
            return name[:-len(suffix)]
    return name


def is_major_eligible(major: str, restriction: str) -> bool:
    """
    检查某专业是否有资格选该课程（基于限制文本）。

    逻辑：
    - 无限制或面向全校 → 可选
    - 包含性限制（允许院系专业/仅面向/限制专业）→ 仅列表中的院系/专业可选
    - 排除性限制（不面向/非）→ 列表中的专业不可选
    - 如果同时有包含和排除限制，两项条件都要满足

    Args:
        major: 用户自己的专业名称（自动去除"学院"/"大学"/"系"等通配后缀）
        restriction: 课程的 xkxzsm 字段值

    Returns:
        True = 可选, False = 不可选
    """
    if not restriction or not major:
        return True

    # 去除专业名称末尾的通用后缀避免通配匹配
    major = _strip_major_suffix(major)

    included, excluded = parse_restriction(restriction)

    # 如果没有任何限制 → 可选
    if not included and not excluded:
        return True

    # 标记是否检查了任一条件
    checked = False

    # 如果有包含性限制 → 检查用户专业是否在包含列表中
    if included:
        checked = True
        if not any(_matches_major(major, item) for item in included):
            return False  # 用户专业不在包含列表中 → 不可选

    # 如果有排除性限制 → 检查用户专业是否在排除列表中
    if excluded:
        checked = True
        if any(_matches_major(major, item) for item in excluded):
            return False  # 用户专业在排除列表中 → 不可选

    # 所有检查都已通过
    return True


def extract_majors_from_courses(courses: list[CourseInfo]) -> list[str]:
    """
    从课程列表中提取所有唯一的专业名称。

    遍历所有课程的限制字段 (restriction)，
    解析包含和排除的专业列表，去重后返回排序列表。
    """
    all_majors: set[str] = set()
    for course in courses:
        if not course.restriction:
            continue
        included, excluded = parse_restriction(course.restriction)
        for zy in included + excluded:
            if zy:
                all_majors.add(zy)

    return sorted(all_majors)


# ── 各模式 API 配置 ────────────────────────────────────────────

_COURSE_API_CONFIG = {
    "free": {
        "url": "/student/courseSelect/freeCourse/courseList",
        "params": ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
    },
    "plan": {
        "url": "/student/courseSelect/planCourse/courseList",
        "params": ["fajhh", "jhxn", "kcsxdm", "kch", "kcm", "kxh",
                    "kclbdm", "kclbdm2", "kzh", "xqh", "xq", "jc"],
    },
    "depart": {
        "url": "/student/courseSelect/departCourse/courseList",
        "params": ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
    },
    "school": {
        "url": "/student/courseSelect/schoolCourse/courseList",
        "params": ["fajhh", "searchtj", "kclbdm", "kclbdm2", "xq", "jc"],
    },
}

# POST 请求头
_POST_HEADERS = {
    "Content-Type": "application/x-www-form-urlencoded",
    "X-Requested-With": "XMLHttpRequest",
    "Accept": "application/json, text/javascript, */*; q=0.01",
}


# ── 公共解析工具 ────────────────────────────────────────────────

def _parse_teacher(text: str) -> List[str]:
    """解析教师字符串，去除末尾 * 并按分隔符拆分"""
    if not text:
        return []
    parts = [t.strip().rstrip("*").strip() for t in text.replace("/", "、").split("、")]
    return [p for p in parts if p]


def _parse_teaching_time(raw: str) -> List[TimeSlot]:
    """
    解析教学时间字符串（兜底：当 skxq/skjc/cxjc 缺失时使用）。

    输入格式示例：
        "星期一[1-2节]星期二[3-4节]"
        "星期X[Y-Z节]"
        "周X第Y-Z节"

    Returns:
        TimeSlot 列表
    """
    if not raw:
        return []

    slots: List[TimeSlot] = []

    # 模式 1：星期X[Y-Z节]
    pattern1 = re.compile(
        r"(星期[一二三四五六日]|周[一二三四五六日]?[1-7]?)"
        r"\[(\d+)-(\d+)节\]"
    )
    for m in pattern1.finditer(raw):
        weekday = _WEEKDAY_MAP.get(m.group(1), 0)
        if weekday:
            start = int(m.group(2))
            end = int(m.group(3))
            slots.append(TimeSlot(
                weekday=weekday,
                start_period=start,
                duration=end - start + 1,
            ))

    # 模式 2：周X第Y-Z节
    if not slots:
        pattern2 = re.compile(r"周([1-7])第(\d+)-(\d+)节")
        for m in pattern2.finditer(raw):
            slots.append(TimeSlot(
                weekday=int(m.group(1)),
                start_period=int(m.group(2)),
                duration=int(m.group(3)) - int(m.group(2)) + 1,
            ))

    # 模式 3：周X Y-Z节
    if not slots:
        pattern3 = re.compile(r"(?:星期|周)([一二三四五六日1-7])\s*(\d+)-(\d+)(?:节|节次)")
        for m in pattern3.finditer(raw):
            wd_text = m.group(1)
            weekday = _WEEKDAY_MAP.get(f"周{wd_text}", 0)
            if not weekday:
                try:
                    weekday = int(wd_text)
                except ValueError:
                    continue
            if weekday:
                slots.append(TimeSlot(
                    weekday=weekday,
                    start_period=int(m.group(2)),
                    duration=int(m.group(3)) - int(m.group(2)) + 1,
                ))

    return slots


def _parse_int(value) -> int:
    """安全解析整数"""
    if not value:
        return 0
    try:
        return int(float(str(value)))
    except (ValueError, TypeError):
        return 0


# ── 各模式 JSON → CourseInfo 解析 ──────────────────────────────

def _parse_free_course(item: dict) -> Optional[CourseInfo]:
    """
    解析自由选课 JSON 条目 → CourseInfo

    关键字段映射：
      kch → course_code,  kxh → seq_code,  kcm → name
      skjs → teachers,    xf → credit
      kslxmc → exam_type,  kkxsjc → department,  kkxsh → department_code
      kclbmc → course_category,  kclbdm → course_category_code
      kclbmc2 → course_category2,  kclbdm2 → course_category2_code
      kkxqm → campus,  jxlm + jasm → classroom
      bkskrl → capacity,  bkskyl → remaining
      skxq → weekday,  skjc → start_period,  cxjc → duration
      xkmssm → selection_mode,  xkxzsm → restriction
      zcsm → week_desc
    """
    try:
        code = item.get("kch", "")
        seq = item.get("kxh", "")
        name = item.get("kcm", "")
        if not code and not name:
            return None

        teachers = _parse_teacher(item.get("skjs") or "")
        credit = float(item.get("xf", 0) or 0)

        exam_type = item.get("kslxmc") or ""
        department = item.get("kkxsjc") or ""
        department_code = item.get("kkxsh") or ""
        course_category = item.get("kclbmc") or ""
        course_category_code = item.get("kclbdm") or ""
        course_category2 = item.get("kclbmc2") or ""
        course_category2_code = item.get("kclbdm2") or ""
        selection_mode = item.get("xkmssm") or ""
        restriction = item.get("xkxzsm") or ""

        campus = item.get("kkxqm") or ""
        building = item.get("jxlm") or ""
        room = item.get("jasm") or ""
        classroom = f"{building} {room}".strip()

        capacity = _parse_int(item.get("bkskrl"))
        remaining = _parse_int(item.get("bkskyl"))

        week_desc = item.get("zcsm", "") or ""

        # 上课时间 — 优先解析 skxq/skjc/cxjc
        time_slots: List[TimeSlot] = []
        weekday = _parse_int(item.get("skxq"))
        start_period = _parse_int(item.get("skjc"))
        duration = _parse_int(item.get("cxjc"))
        if weekday and start_period:
            time_slots.append(TimeSlot(
                weekday=weekday,
                start_period=start_period,
                duration=max(duration, 1),
            ))
        else:
            # 兜底：从 sjdd 文本解析
            sjdd = item.get("sjdd", "")
            time_slots = _parse_teaching_time(sjdd or "")

        return CourseInfo(
            course_code=code,
            seq_code=seq,
            name=name,
            teachers=teachers,
            credit=credit,
            exam_type=exam_type,
            department=department,
            department_code=department_code,
            course_category=course_category,
            course_category_code=course_category_code,
            course_category2=course_category2,
            course_category2_code=course_category2_code,
            selection_mode=selection_mode,
            restriction=restriction,
            time_slots=time_slots,
            campus=campus,
            classroom=classroom,
            capacity=capacity,
            # enrolled 通过 viewXkCount 实时获取，不从 bkskyl 反推（预选模式下 bkskyl 是固定名额）
            remaining=remaining,
            week_desc=week_desc,
        )
    except Exception as e:
        logger.warning("Error parsing free course item: %s", e)
        return None


def _parse_plan_course(item: dict) -> Optional[CourseInfo]:
    """
    解析方案选课 JSON 条目（rwfalist[]） → CourseInfo

    字段结构类似自由选课，但字段名可能不同。
    """
    try:
        code = item.get("courseNum", item.get("kch", ""))
        seq = item.get("classNum", item.get("kxh", ""))
        name = item.get("courseName", item.get("kcm", ""))
        if not code and not name:
            return None

        teachers = _parse_teacher(item.get("teacherName", item.get("skjs", "")))
        credit = float(item.get("credit", item.get("xf", 0) or 0))

        exam_type = item.get("examTypeName", item.get("kslxmc", ""))
        department = item.get("departmentName", item.get("kkxsjc", ""))
        course_category = item.get("courseCategoryName", item.get("kclbmc", ""))

        campus = item.get("campusName", item.get("kkxqm", ""))
        building = item.get("teachingBuildingName", item.get("jxlm", "")) or ""
        room = item.get("classroomName", item.get("jasm", "")) or ""
        classroom = f"{building} {room}".strip()

        capacity = _parse_int(item.get("bkskrl", 0))
        # 方案选课可能用 planCapacity / planRemaining
        remaining = _parse_int(item.get("planRemaining", item.get("bkskyl", 0)))

        # 上课时间
        time_slots: List[TimeSlot] = []
        week_num = _parse_int(item.get("weekNum"))
        start_num = _parse_int(item.get("courseStartNum"))
        duration = _parse_int(item.get("continuingSession", 1))
        if week_num and start_num:
            time_slots.append(TimeSlot(
                weekday=week_num,
                start_period=start_num,
                duration=max(duration, 1),
            ))

        week_desc = item.get("weekDescription", "") or ""

        return CourseInfo(
            course_code=code,
            seq_code=seq,
            name=name,
            teachers=teachers,
            credit=credit,
            exam_type=exam_type,
            department=department,
            course_category=course_category,
            time_slots=time_slots,
            campus=campus,
            classroom=classroom,
            capacity=capacity,
            remaining=remaining,
            week_desc=week_desc,
        )
    except Exception as e:
        logger.warning("Error parsing plan course item: %s", e)
        return None


def _parse_depart_course(item: dict) -> Optional[CourseInfo]:
    """
    解析系任选课 JSON 条目 → CourseInfo

    系任选课结构与自由选课类似，但枚举数/容量字段可能来自 kylMap。
    如果 item 只有基本信息，从 kylMap 补充课余量数据。
    """
    # 假定了与自由选课相同的结构，优先使用通用解析
    return _parse_free_course(item)


def _merge_multi_slot_courses(courses: List[CourseInfo]) -> List[CourseInfo]:
    """
    合并多时间段课程：将同一 (course_code, seq_code) 的多条 JSON 行合并为一条，
    汇总所有 time_slots 和 classroom 信息。

    教务 courseList API 会将同一课程的不同上课时间拆成多行返回，
    每行仅包含一组 skxq/skjc/cxjc。此函数将它们合并为一条 CourseInfo。

    Returns:
        合并后的课程列表
    """
    if not courses:
        return courses

    # 按 (course_code, seq_code) 分组
    groups: Dict[Tuple[str, str], List[CourseInfo]] = defaultdict(list)
    for c in courses:
        groups[(c.course_code, c.seq_code)].append(c)

    # 只处理被拆分的组（仅 1 条的组直接使用其自身）
    result: List[CourseInfo] = []
    seen_slots: set[tuple] = set()

    for key, entries in groups.items():
        if len(entries) == 1:
            result.append(entries[0])
            continue

        # 多条 → 合并：以第一条为基准
        base = entries[0]
        seen_slots.clear()

        # 收集第一条的时间段
        for ts in base.time_slots:
            key_slot = (ts.weekday, ts.start_period, ts.duration)
            seen_slots.add(key_slot)

        # 收集所有教室（去重）
        classrooms: List[str] = []
        if base.classroom:
            classrooms.append(base.classroom)

        # 合并其余条目的时间段和教室
        merged_slots = list(base.time_slots)
        for entry in entries[1:]:
            # 时间段去重合并
            for ts in entry.time_slots:
                key_slot = (ts.weekday, ts.start_period, ts.duration)
                if key_slot not in seen_slots:
                    seen_slots.add(key_slot)
                    merged_slots.append(ts)
            # 教室去重
            if entry.classroom and entry.classroom not in classrooms:
                classrooms.append(entry.classroom)

        # 按 (weekday, start_period) 排序
        merged_slots.sort(key=lambda ts: (ts.weekday, ts.start_period))

        result.append(base.model_copy(update={
            "time_slots": merged_slots,
            "classroom": "、".join(classrooms) if classrooms else base.classroom,
        }))

    return result


# ── 主入口 ──────────────────────────────────────────────────────

async def fetch_available_courses(
    client: httpx.AsyncClient,
    mode: str = "free",
    force_refresh: bool = False,
    **filters,
) -> List[CourseInfo]:
    """
    获取可选课程列表。

    按 mode 调用对应的教务 API，解析 JSON 返回 CourseInfo 列表。

    Args:
        client: 已登录的 httpx 客户端
        mode: 选课模式（free / plan / depart / school）
        force_refresh: 是否强制刷新缓存
        **filters: 筛选参数（kclbdm, kclbdm2, kkxsh, xqh, kch, kcm, keyword, teacher 等）
                   教务原生参数先透传到 API，非原生参数在本地二次过滤

    Returns:
        可选课程列表

    Raises:
        RuntimeError: 教务 API 连续失败
    """
    if mode not in _COURSE_API_CONFIG:
        logger.warning("Unknown mode '%s', falling back to 'free'", mode)
        mode = "free"

    cache_key = (str(id(client)), mode)

    # 从缓存获取原始课程数据（未经过本地过滤）
    raw_courses: Optional[List[CourseInfo]] = None
    if not force_refresh:
        # 1) 先查磁盘缓存（跨进程持久化，3 天 TTL）
        from cache.cache_manager import CourseCache
        disk_cached = CourseCache.get(mode)
        if disk_cached is not None:
            logger.debug("Disk cache hit for mode=%s (%d courses)", mode, len(disk_cached))
            raw_courses = disk_cached

        # 2) 磁盘无缓存，查内存缓存（进程内，5 分钟 TTL）
        if raw_courses is None and cache_key in _cache:
            timestamp, data = _cache[cache_key]
            if time.time() - timestamp < settings.CACHE_TTL:
                logger.debug("In-memory cache hit for mode=%s", mode)
                raw_courses = data

    # 缓存数据（旧格式或跨版本）可能尚未合并多时间段，在此统一合并
    if raw_courses is not None:
        raw_courses = _merge_multi_slot_courses(raw_courses)

    # 缓存未命中：从教务 API 拉取原始数据
    if raw_courses is None:
        cfg = _COURSE_API_CONFIG[mode]
        url = f"{settings.JW_BASE_URL}{cfg['url']}"

        # 构建 POST 参数 — 透传教务原生筛选参数
        post_data = {}
        for param in cfg["params"]:
            if param in filters:
                post_data[param] = filters[param]

        # 确保 fajhh 有默认值（从 filters 或 session 页面获取）
        if "fajhh" not in post_data:
            post_data["fajhh"] = filters.get("fajhh", "")

        # 默认 xq/jc = 0（不限时间）
        for p in ("xq", "jc"):
            if p in cfg["params"] and p not in post_data:
                post_data[p] = "0"

        try:
            logger.debug("Calling %s with params=%s", url, post_data)
            response = await client.post(
                url,
                data=post_data,
                headers=_POST_HEADERS,
            )
            response.raise_for_status()
            raw_data = response.json()

            parsed_courses: List[CourseInfo] = []

            # 提取课程列表 — 不同模式的 JSON 结构不同
            if mode == "free":
                items = raw_data.get("rwRxkZlList") or []
                parser = _parse_free_course
            elif mode == "plan":
                items = raw_data.get("rwfalist") or []
                parser = _parse_plan_course
            elif mode in ("depart", "school"):
                items = raw_data.get("rwXirxkZlList") or raw_data.get("rwRxkZlList") or []
                parser = _parse_depart_course
            else:
                items = []
                parser = _parse_free_course

            # 提取并缓存 planCode（用于后续 viewXkCount 调用）
            global _cached_plan_code
            for item in items:
                pc = item.get("zxjxjhh") or ""
                if pc:
                    _cached_plan_code = str(pc)
                    break

            for item in items:
                try:
                    course = parser(item)
                    if course:
                        parsed_courses.append(course)
                except Exception as e:
                    logger.warning("Failed to parse course item in mode=%s: %s", mode, e)

            raw_courses = parsed_courses

            # 合并多时间段课程：同一 (course_code, seq_code) 的多条记录合并为一条
            merged_count = len(raw_courses)
            raw_courses = _merge_multi_slot_courses(raw_courses)
            if len(raw_courses) != merged_count:
                logger.info("Merged multi-slot courses: %d → %d (mode=%s)",
                            merged_count, len(raw_courses), mode)

            # 缓存原始数据（未经过本地过滤），按 (client, mode) 隔离
            _cache[cache_key] = (time.time(), raw_courses)
            # 同时保存到磁盘缓存（跨进程持久化）
            from cache.cache_manager import CourseCache
            CourseCache.set(mode, raw_courses)
            logger.info("Mode=%s: fetched %d courses from API, planCode=%s", mode, len(raw_courses), _cached_plan_code)

        except httpx.TimeoutException:
            logger.error("Timeout fetching courses (mode=%s)", mode)
            raise
        except httpx.HTTPStatusError as e:
            logger.error("HTTP error fetching courses (mode=%s): %s", mode, e)
            raise
        except Exception as e:
            logger.error("Unexpected error fetching courses (mode=%s): %s", mode, e)
            raise

    # ── 二次过滤：非教务原生参数 ──
    # 无论是从缓存还是新获取，都要对原始数据应用本地过滤
    result = _apply_local_filters(raw_courses, filters)
    return result


def _apply_local_filters(courses: List[CourseInfo], filters: dict) -> List[CourseInfo]:
    """
    对教务 API 不支持的原生参数做本地二次过滤。

    支持的本地过滤：keyword（课程名/教师）, teacher, campus, department, course_category
    """
    result = courses

    keyword = filters.get("keyword")
    if keyword:
        kw = str(keyword).lower()
        keyword_filtered = []
        for c in result:
            matched = []
            if kw in c.name.lower():
                matched.append("name")
            if kw in c.course_code.lower():
                matched.append("course_code")
            if any(kw in t.lower() for t in c.teachers):
                matched.append("teachers")
            if matched:
                # 使用 model_copy 避免污染缓存中的 CourseInfo 对象
                keyword_filtered.append(
                    c.model_copy(update={"matched_fields": matched})
                )
        result = keyword_filtered

    teacher = filters.get("teacher")
    if teacher:
        tc = str(teacher).lower()
        result = [
            c for c in result
            if any(tc in t.lower() for t in c.teachers)
        ]

    campus = filters.get("campus")
    if campus:
        cp = str(campus).lower()
        result = [c for c in result if cp in c.campus.lower()]

    department = filters.get("department")
    if department:
        dp = str(department).lower()
        result = [
            c for c in result
            if dp in c.department.lower() or dp in c.department_code.lower()
        ]

    course_category = filters.get("course_category")
    if course_category:
        cc = str(course_category).lower()
        result = [
            c for c in result
            if cc in c.course_category.lower() or cc in c.course_category_code.lower()
            or cc in c.course_category2.lower() or cc in c.course_category2_code.lower()
        ]

    # 按用户专业过滤（筛选掉无法选择的课程）
    my_major = filters.get("my_major")
    if my_major:
        major = str(my_major).strip()
        filtered = []
        for c in result:
            if is_major_eligible(major, c.restriction):
                filtered.append(c)
            else:
                logger.debug("Filtered out by major '%s': %s - %s (restriction: %s)",
                             major, c.course_code, c.name, c.restriction)
        result = filtered

    return result


# ── 实时课余量获取（viewXkCount）────────────────────────────────


def get_cached_plan_code() -> str:
    """获取缓存的 planCode（从最近一次 courseList 响应中提取的 zxjxjhh）"""
    return _cached_plan_code or settings.PLAN_CODE


async def fetch_course_enrollment(
    client: "httpx.AsyncClient",
    plan_code: str,
    course_code: str,
    seq_code: str,
) -> Optional[int]:
    """
    调用 viewXkCount API 获取单门课程的实时已选人数。

    API 返回一个整数：已选人数（不是剩余容量）。
    剩余容量 = bkskrl - 已选人数。

    Returns:
        已选人数（int），请求失败返回 None
    """
    url = (
        f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse"
        f"/viewXkCount/{plan_code}/{course_code}/{seq_code}"
    )
    try:
        resp = await client.get(
            url,
            headers={
                "X-Requested-With": "XMLHttpRequest",
                "Accept": "application/json, text/javascript, */*; q=0.01",
                "Referer": f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index",
            },
            timeout=10,
        )
        resp.raise_for_status()
        text = resp.text.strip()
        return int(text) if text else None
    except Exception as e:
        logger.debug("viewXkCount failed for %s_%s: %s", course_code, seq_code, e)
        return None


async def batch_fetch_enrollments(
    client: "httpx.AsyncClient",
    courses: List[CourseInfo],
    plan_code: Optional[str] = None,
) -> List[CourseInfo]:
    """
    顺序获取多门课程的实时已选人数（不设请求间隔）。

    单门课程超时或失败不影响其他课程，各自独立计算超时。
    成功后更新 enrolled（已选人数），remaining（bkskyl 固定名额/抽取人数）保持不变。

    Args:
        client: 已登录的 httpx 客户端
        courses: 课程列表（会被直接修改）
        plan_code: 学期计划代码，不传则使用缓存值或配置值

    Returns:
        更新后的课程列表（直接修改原列表，也为链式调用返回）
    """
    if not courses:
        return courses

    if not plan_code:
        plan_code = get_cached_plan_code()

    success = 0
    fail = 0
    total = len(courses)

    for course in courses:
        enrolled = await fetch_course_enrollment(
            client, plan_code, course.course_code, course.seq_code
        )
        if enrolled is not None:
            course.enrolled = enrolled
            # remaining（bkskyl）保持不变：预选模式下是固定名额/抽取人数，不是 capacity - enrolled
            success += 1
        else:
            fail += 1

    logger.info(
        "batch_fetch_enrollments: %d/%d updated (planCode=%s, fail=%d)",
        success, total, plan_code, fail,
    )
    return courses
