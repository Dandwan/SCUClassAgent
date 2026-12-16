"""课名 / 教师名归一化与学院映射。

本模块从 `teacher-rating/scripts/build_profiles.py` 移植，规则与该脚本保持一致，
不要在实现中重新发明匹配口径。仅保留评价库匹配所需的四个定义：

- `CACHE_DEPT_TO_STD`：教务官方院系简称 → 评价库标准学院名。
- `norm_course_name(name)`：NFKC、全角括号转半角、去空格、统一连字符、
  括号内罗马数字 I/II/… 转 1/2/…。
- `split_teachers(raw)`：NFKC、`*`/`＊` 转空格、去末尾「等」、按
  `，,、;；/` 切分，连续拉丁词合并为一个英文名；返回 `(tokens, 是否有主讲标记)`。
- `normalize_name(tok)`：去 `*`、中文去空格、英文 Title Case、去「老师/教授」后缀。
"""

from __future__ import annotations

import re
import unicodedata

# 教务缓存 department（官方简称）-> 本档案标准名
CACHE_DEPT_TO_STD = {
    "外国语学院": "外国语学院", "马克思主义学院": "马克思主义学院",
    "体育学院": "体育学院", "物理学院": "物理学院",
    "临床医学院": "华西临床医学院", "计算机学院": "计算机学院",
    "化工学院": "化学工程学院", "数学学院": "数学学院",
    "基法学院": "华西基础医学与法医学院", "艺术学院": "艺术学院",
    "化学实验中心": "化学基础实验教学中心", "商学院": "商学院",
    "公共卫生学院": "华西公共卫生学院", "建环学院": "建筑与环境学院",
    "经济学院": "经济学院", "机械学院": "机械工程学院",
    "软件学院": "软件学院", "历史学院": "历史文化学院",
    "轻工学院": "轻工科学与工程学院", "文新学院": "文学与新闻学院",
    "电气学院": "电气工程学院", "电子信息学院": "电子信息学院",
    "生命学院": "生命科学学院", "公共管理学院": "公共管理学院",
    "化学学院": "化学学院", "材料学院": "材料科学与工程学院",
    "口腔医学院": "华西口腔医学院", "水电学院": "水利水电学院",
    "高分子学院": "高分子科学与工程学院", "图书馆": "图书馆",
    "匹兹堡学院": "匹兹堡学院", "电工电子中心": "电工电子中心",
    "计算机学院（软件学院）": "计算机学院", "心理健康中心": "心理健康教育中心",
    "药学院": "华西药学院", "法学院": "法学院",
    "生医学院": "生物医学工程学院", "工程训练中心": "工程训练中心",
    "网安学院": "网络空间安全学院", "灾后重建学院": "灾后重建与管理学院",
    "空天学院": "空天科学与工程学院", "哲学系": "哲学系",
    "武装部": "党委武装部", "国关学院": "国际关系学院",
    "计算机教学中心": "计算机基础教学实验中心", "设备处": "实验室及设备管理处",
    "工程设计中心": "工程设计中心", "就业指导中心": "招生就业处",
    "生物治疗国重": "生物治疗国家重点实验室", "学工部": "党委学生工作部（处）",
    "文学院": "文学与新闻学院", "新传学院": "文学与新闻学院",
    "分析测试中心": "分析测试中心", "人工智能学院": "人工智能学院",
    "碳中和未来技术学院": "碳中和未来技术学院", "古典学系": "古典学系",
    "奥克兰学院": "奥克兰学院",
}


def split_teachers(raw: str) -> tuple[list[str], bool]:
    """把教师串拆成 token 列表，返回 (tokens, 是否有主讲标记)。

    中文名按空格逐个人拆；连续的拉丁词合并成一个英文名（如 Li Yuniu）。
    """
    s = unicodedata.normalize("NFKC", raw)
    has_primary = bool(re.search(r"[*＊]", s))
    s = s.replace("*", " ").replace("＊", " ")
    s = re.sub(r"等\s*$", "", s)
    out: list[str] = []
    for seg in re.split(r"[，,、;；/]+", s):
        buf: list[str] = []
        for tok in seg.split():
            if re.search(r"[A-Za-z]", tok):
                buf.append(tok)             # 连续拉丁词先缓存
            else:
                if buf:
                    out.append(" ".join(buf))
                    buf = []
                out.append(tok)
        if buf:
            out.append(" ".join(buf))
    return [t for t in out if t], has_primary


def normalize_name(tok: str) -> str:
    t = unicodedata.normalize("NFKC", tok).strip()
    t = t.replace("*", "").replace("＊", "").strip()
    t = re.sub(r"等$", "", t)
    if re.search(r"[A-Za-z]", t):
        return re.sub(r"\s+", " ", t).title()
    t = re.sub(r"(老师|教授)$", "", t)
    return re.sub(r"\s+", "", t)


ROMAN_IN_PAREN = {"I": 1, "II": 2, "III": 3, "IV": 4, "V": 5,
                  "VI": 6, "VII": 7, "VIII": 8, "IX": 9, "X": 10}


def norm_course_name(name: str) -> str:
    s = unicodedata.normalize("NFKC", name)
    s = s.replace("（", "(").replace("）", ")")
    s = re.sub(r"\s+", "", s)
    s = s.replace("－", "-").replace("—", "-").replace("–", "-")

    def repl(m: re.Match) -> str:
        inner = m.group(1)
        if inner in ROMAN_IN_PAREN:
            return f"({ROMAN_IN_PAREN[inner]})"
        return m.group(0)

    s = re.sub(r"\(([IVX]+)\)", repl, s)
    return s
