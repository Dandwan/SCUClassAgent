"""
选课资格启发式判定

只依据现有可得数据给出「可选 / 不可选」与原因：
  · 硬性条件：可选目录课程课余量 ≤ 0、与计划内课程时间冲突。
  · 专业限制：从 restriction 自由文本做启发式匹配；无法解析时只提示，不妄判。
  · 软提示：志愿式选课、限制说明原文。软提示不改变 selectable。

强制加入（forced）由调用方处理：force 只跳过本模块的资格判定，
不跳过课程存在性校验（课程必须能由 scraper 解析出真实时间）。
"""

from __future__ import annotations

import re
from typing import Dict, List, Sequence, Set, Tuple

from models.schemas import PlanItem, PlanSettings, PlanItemEligibility

_LIMIT_WORDS = ("限", "仅限", "只限", "面向")
_MAJOR_CONTEXT = ("专业", "学院", "系", "方向")


def _ident(item: PlanItem) -> str:
    return f"{item.course_code}/{item.seq_code}"


def _period_set(start: int, duration: int) -> Set[int]:
    return set(range(start, start + duration))


def _weeks_overlap(first: Sequence[int], second: Sequence[int]) -> bool:
    # 任一方周次未解析（空）时视为「任意周」，避免漏报冲突。
    if not first or not second:
        return True
    return bool(set(first) & set(second))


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


def _major_reasons(item: PlanItem, settings: PlanSettings) -> Tuple[bool, List[str]]:
    text = (item.restriction or "").strip()
    if not text:
        return True, []
    has_limit = any(word in text for word in _LIMIT_WORDS)
    has_major_context = any(word in text for word in _MAJOR_CONTEXT)
    if not (has_limit and has_major_context):
        # 未表现出专业/学院限制语义，仅作为说明文本。
        return True, [f"限制说明：{text}"]

    major = (settings.my_major or "").strip()
    if not major:
        return True, [f"未设置专业，专业限制未校验：{text}"]

    department = (item.department or "").strip()
    if major in text or (department and department in text):
        return True, []
    return False, [f"专业限制：{text}"]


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


def evaluate_item(
    item: PlanItem,
    items: Sequence[PlanItem],
    settings: PlanSettings,
) -> Tuple[bool, List[str]]:
    """返回（是否可选，原因列表）。原因可能同时包含软提示。"""
    selectable = True
    reasons: List[str] = []

    remaining_reasons = _remaining_reasons(item)
    if remaining_reasons:
        selectable = False
        reasons.extend(remaining_reasons)

    major_ok, major_reasons = _major_reasons(item, settings)
    reasons.extend(major_reasons)
    if not major_ok:
        selectable = False

    conflict_reasons = _conflict_reasons(item, items)
    if conflict_reasons:
        selectable = False
        reasons.extend(conflict_reasons)

    reasons.extend(_grade_reasons(item, settings))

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
