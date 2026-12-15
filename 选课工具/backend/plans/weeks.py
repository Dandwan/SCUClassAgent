"""
周次解析

教务的 week_desc 是自由文本，本模块只做确定性解析：
解析成功返回（升序周次列表, True），任何无法确定的情况都返回（[], False），
绝不猜测或静默按全学期计算。
"""

from __future__ import annotations

import re
from typing import Iterable, List, Tuple

from config import settings

# 全角数字/标点 → 半角
_TRANSLATION = str.maketrans({
    "０": "0", "１": "1", "２": "2", "３": "3", "４": "4",
    "５": "5", "６": "6", "７": "7", "８": "8", "９": "9",
    "，": ",", "、": ",", "；": ",", ";": ",",
    "－": "-", "—": "-", "–": "-", "～": "-", "~": "-",
    "（": "(", "）": ")",
})

# 单个周次或 a-b 范围
_WEEK_TOKEN = re.compile(r"\d+(?:\s*-\s*\d+)?")

# 合理周次上界：超出的数字视为无法确定，宁可解析失败
_MAX_WEEK = 60


def _normalize(week_desc: str) -> str:
    return week_desc.translate(_TRANSLATION)


def parse_weeks(week_desc: str) -> Tuple[List[int], bool]:
    """
    解析周次描述。

    Args:
        week_desc: 教务周次文本，如 "1-16周"、"1-8,10-16周"、"2-16双周"。

    Returns:
        (周次升序去重列表, 是否成功解析)。空文本、无数字、反向区间、
        单双周标记冲突或周次越界均返回 ([], False)。
    """
    if not isinstance(week_desc, str) or not week_desc.strip():
        return [], False

    text = _normalize(week_desc)

    has_odd = "单" in text
    has_even = "双" in text
    # 单/双同时出现 → 语义无法确定，不猜测
    if has_odd and has_even:
        return [], False

    weeks: set[int] = set()
    matched = False
    for match in _WEEK_TOKEN.finditer(text):
        token = match.group(0)
        matched = True
        if "-" in token:
            raw_start, raw_end = token.split("-", 1)
            try:
                start, end = int(raw_start), int(raw_end)
            except ValueError:
                return [], False
            if start < 1 or end > _MAX_WEEK or start > end:
                return [], False
            weeks.update(range(start, end + 1))
        else:
            try:
                week = int(token)
            except ValueError:
                return [], False
            if week < 1 or week > _MAX_WEEK:
                return [], False
            weeks.add(week)

    if not matched:
        return [], False

    if has_odd:
        weeks = {w for w in weeks if w % 2 == 1}
    elif has_even:
        weeks = {w for w in weeks if w % 2 == 0}

    if not weeks:
        return [], False

    return sorted(weeks), True


def _item_weeks(item) -> List[int]:
    """兼容 PlanItem 与 dict 两种形态，取已解析周次。"""
    if isinstance(item, dict):
        raw = item.get("weeks") or []
    else:
        raw = getattr(item, "weeks", []) or []
    return [int(w) for w in raw]


def max_week(items: Iterable) -> int:
    """
    取所有课程项已解析周次的最大值。

    无任何可用周次时返回 ``settings.default_total_weeks``。
    """
    weeks: List[int] = []
    for item in items:
        weeks.extend(_item_weeks(item))
    return max(weeks) if weeks else settings.default_total_weeks
