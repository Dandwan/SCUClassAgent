"""
选课资格启发式判定（任务 007 s2：两层判定）

只依据现有可得数据给出「可选 / 不可选」与原因：

  · 硬性条件（会改变 ``selectable``）：可选目录课程课余量 ≤ 0、
    与计划内课程时间冲突。
  · 软提示（不改变 ``selectable``）：专业限制、年级、校区、必选课程名、
    希望/规避词条、兴趣/不感兴趣方向、志愿式选课与限制说明原文。

软提示必须可解释：能由数据确定的只有「早八 = 1-2 节」「晚课 = 9-12 节」
与「本校区（校区文本相等）」；其余词条只对课程名、类别、院系做包含匹配，
无法判断的偏好（给分高低、作业多少、考勤频率等）不伪造结论。

强制加入（forced）由调用方处理：force 只跳过本模块的资格判定，
不跳过课程存在性校验（课程必须能由 scraper 解析出真实时间）。
"""

from __future__ import annotations

import re
from typing import Dict, List, Sequence, Set, Tuple

from models.schemas import PlanItem, PlanSettings, PlanItemEligibility

_LIMIT_WORDS = ("限", "仅限", "只限", "面向")
_MAJOR_CONTEXT = ("专业", "学院", "系", "方向")
_EARLY_PERIODS = frozenset({1, 2})
_EVENING_PERIODS = frozenset({9, 10, 11, 12})


def _ident(item: PlanItem) -> str:
    return f"{item.course_code}/{item.seq_code}"


def _period_set(start: int, duration: int) -> Set[int]:
    return set(range(start, start + duration))


def _weeks_overlap(first: Sequence[int], second: Sequence[int]) -> bool:
    # 任一方周次未解析（空）时视为「任意周」，避免漏报冲突。
    if not first or not second:
        return True
    return bool(set(first) & set(second))


def _occupied_periods(item: PlanItem) -> Set[int]:
    periods: Set[int] = set()
    for slot in item.time_slots:
        periods |= _period_set(slot.start_period, slot.duration)
    return periods


def _conflict_reasons(item: PlanItem, items: Sequence[PlanItem]) -> List[str]:
    reasons: List[str] = []
    for other in items:
        if other is item or _ident(other) == _ident(item):
            continue
        for slot_a in item.time_slots:
            hit = False
            for slot_b in other.time_slots:
                if slot_a.weekday != slot_b.weekday:
                    continue
                overlap = _period_set(slot_a.start_period, slot_a.duration) & _period_set(
                    slot_b.start_period, slot_b.duration
                )
                if overlap and _weeks_overlap(item.weeks, other.weeks):
                    periods = ",".join(str(p) for p in sorted(overlap))
                    reasons.append(
                        f"与 {other.name or _ident(other)} 时间冲突（周"
                        f"{slot_a.weekday} 第{periods}节）"
                    )
                    hit = True
                    break
            if hit:
                break
    return reasons


def _remaining_reasons(item: PlanItem) -> List[str]:
    # 真实课表来源的课程已在课表里，容量字段为 0，不能据此判不可选。
    if item.source != "catalog":
        return []
    if item.remaining <= 0:
        return ["课余量为 0（已满或不可选）"]
    return []


def _unique(values: Sequence[str]) -> List[str]:
    """去空、去重并保持原顺序。"""
    result: List[str] = []
    for value in values or []:
        text = str(value or "").strip()
        if text and text not in result:
            result.append(text)
    return result


def _major_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    """专业限制只作软提示，不改变 ``selectable``。"""
    text = (item.restriction or "").strip()
    if not text:
        return []
    has_limit = any(word in text for word in _LIMIT_WORDS)
    has_major_context = any(word in text for word in _MAJOR_CONTEXT)
    if not (has_limit and has_major_context):
        # 未表现出专业/学院限制语义，仅作为说明文本。
        return [f"限制说明：{text}"]

    major = (settings.my_major or "").strip()
    if not major:
        return [f"未设置专业，专业限制未校验：{text}"]

    department = (item.department or "").strip()
    if major in text or (department and department in text):
        return []
    return [f"专业限制提示（软提示，不改变可选性）：{text}"]


_GRADE_PATTERN = re.compile(r"\d{2,4}\s*级|年级")


def _grade_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    """年级只作软提示，不改变可选性，避免误判。"""
    text = (item.restriction or "").strip()
    if not text or not _GRADE_PATTERN.search(text):
        return []
    grade = (settings.my_grade or "").strip()
    if not grade:
        return [f"未设置年级，年级限制未校验：{text}"]
    if grade in text:
        return []
    return [f"年级限制提示：{text}"]


def _campus_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    """校区按文本相等比较；任一方缺失时不作结论。"""
    course_campus = (item.campus or "").strip()
    user_campus = (settings.campus or "").strip()
    if not course_campus or not user_campus:
        return []
    if course_campus != user_campus:
        return [
            f"校区提示：课程在 {course_campus}，你的校区为 {user_campus}"
            "（软提示，不改变可选性）"
        ]
    if "本校区" in _unique(settings.preferred_tags):
        return [f"符合希望：本校区（{course_campus}）"]
    return []


def _course_text(item: PlanItem) -> str:
    """词条只匹配课程名、类别与院系，避免对未知属性伪造结论。"""
    return " ".join(
        text
        for text in (
            item.name or "",
            item.course_category or "",
            item.course_category2 or "",
            item.department or "",
        )
        if text
    )


def _tag_matches(tag: str, item: PlanItem, text: str, periods: Set[int]) -> bool:
    if tag == "早八":
        return bool(periods & _EARLY_PERIODS)
    if tag == "晚课":
        return bool(periods & _EVENING_PERIODS)
    if tag == "本校区":
        # 由 ``_campus_reasons`` 统一处理，避免重复。
        return False
    return tag in text


def _tag_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    text = _course_text(item)
    periods = _occupied_periods(item)
    reasons: List[str] = []
    for tag in _unique(settings.preferred_tags):
        if _tag_matches(tag, item, text, periods):
            reasons.append(f"符合希望：{tag}")
    for tag in _unique(settings.avoid_tags):
        if _tag_matches(tag, item, text, periods):
            reasons.append(f"命中规避偏好：{tag}")
    return reasons


def _required_course_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    text = _course_text(item)
    return [
        f"命中必选课程：{name}"
        for name in _unique(settings.required_courses)
        if name in text
    ]


def _direction_reasons(item: PlanItem, settings: PlanSettings) -> List[str]:
    text = _course_text(item)
    reasons: List[str] = []
    for direction in _unique(settings.interest_directions):
        if direction in text:
            reasons.append(f"命中兴趣方向：{direction}")
    for direction in _unique(settings.disinterest_directions):
        if direction in text:
            reasons.append(f"命中不感兴趣方向：{direction}")
    return reasons


def evaluate_item(
    item: PlanItem,
    items: Sequence[PlanItem],
    settings: PlanSettings,
) -> Tuple[bool, List[str]]:
    """返回（是否可选，原因列表）。

    只有课余量与计划内时间冲突会把 ``selectable`` 置为 ``False``；
    其余条件均作为可解释的软提示，保持顺序稳定并去重。
    """
    selectable = True
    reasons: List[str] = []

    # ── 硬性事实（改变可选性）──────────────────────────────
    remaining_reasons = _remaining_reasons(item)
    if remaining_reasons:
        selectable = False
        reasons.extend(remaining_reasons)

    conflict_reasons = _conflict_reasons(item, items)
    if conflict_reasons:
        selectable = False
        reasons.extend(conflict_reasons)

    # ── 软提示（不改变可选性，顺序固定）────────────────────
    reasons.extend(_major_reasons(item, settings))
    reasons.extend(_grade_reasons(item, settings))
    reasons.extend(_campus_reasons(item, settings))
    reasons.extend(_required_course_reasons(item, settings))
    reasons.extend(_tag_reasons(item, settings))
    reasons.extend(_direction_reasons(item, settings))

    if item.selection_mode == "志愿式":
        reasons.append("志愿式选课：需抽签/志愿录取")

    # 去重但保持顺序
    deduped: List[str] = []
    for reason in reasons:
        if reason not in deduped:
            deduped.append(reason)
    return selectable, deduped


def apply_eligibility(
    items: Sequence[PlanItem],
    settings: PlanSettings,
) -> List[PlanItem]:
    """就地为每个 item 写入 selectable / select_reasons，返回同一列表。"""
    for item in items:
        selectable, reasons = evaluate_item(item, items, settings)
        item.selectable = selectable
        item.select_reasons = reasons
    return list(items)


def build_eligibility(
    items: Sequence[PlanItem],
    settings: PlanSettings,
    probabilities: Dict[str, float],
) -> List[PlanItemEligibility]:
    """为分析结果构造逐门资格条目。"""
    result: List[PlanItemEligibility] = []
    for item in items:
        selectable, reasons = evaluate_item(item, items, settings)
        result.append(
            PlanItemEligibility(
                course_code=item.course_code,
                seq_code=item.seq_code,
                name=item.name,
                selectable=selectable,
                forced=item.forced,
                reasons=reasons,
                probability=probabilities.get(_ident(item), 0.0),
            )
        )
    return result
