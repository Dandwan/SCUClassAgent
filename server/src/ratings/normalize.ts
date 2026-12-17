/**
 * 课名 / 教师名归一化与学院映射。
 *
 * 从原 Python `ratings/normalize.py`（源自 `teacher-rating/scripts/build_profiles.py`）
 * 逐条移植，规则保持一致，不在实现中重新发明匹配口径：
 *
 * - `CACHE_DEPT_TO_STD`：教务官方院系简称 → 评价库标准学院名。
 * - `normCourseName`：NFKC、全角括号转半角、去空格、统一连字符、
 *   括号内罗马数字 I/II/… 转 1/2/…。
 * - `splitTeachers`：NFKC、`*`/`＊` 转空格、去末尾「等」、按
 *   `，,、;；/` 切分，连续拉丁词合并为一个英文名；返回
 *   `{ tokens, hasPrimary }`。
 * - `normalizeName`：去 `*`、中文去空格、英文 Title Case、去「老师/教授」后缀。
 */

/** 教务缓存 department（官方简称）→ 本档案标准名。 */
export const CACHE_DEPT_TO_STD: Readonly<Record<string, string>> = Object.freeze({
  外国语学院: "外国语学院",
  马克思主义学院: "马克思主义学院",
  体育学院: "体育学院",
  物理学院: "物理学院",
  临床医学院: "华西临床医学院",
  计算机学院: "计算机学院",
  化工学院: "化学工程学院",
  数学学院: "数学学院",
  基法学院: "华西基础医学与法医学院",
  艺术学院: "艺术学院",
  化学实验中心: "化学基础实验教学中心",
  商学院: "商学院",
  公共卫生学院: "华西公共卫生学院",
  建环学院: "建筑与环境学院",
  经济学院: "经济学院",
  机械学院: "机械工程学院",
  软件学院: "软件学院",
  历史学院: "历史文化学院",
  轻工学院: "轻工科学与工程学院",
  文新学院: "文学与新闻学院",
  电气学院: "电气工程学院",
  电子信息学院: "电子信息学院",
  生命学院: "生命科学学院",
  公共管理学院: "公共管理学院",
  化学学院: "化学学院",
  材料学院: "材料科学与工程学院",
  口腔医学院: "华西口腔医学院",
  水电学院: "水利水电学院",
  高分子学院: "高分子科学与工程学院",
  图书馆: "图书馆",
  匹兹堡学院: "匹兹堡学院",
  电工电子中心: "电工电子中心",
  "计算机学院（软件学院）": "计算机学院",
  心理健康中心: "心理健康教育中心",
  药学院: "华西药学院",
  法学院: "法学院",
  生医学院: "生物医学工程学院",
  工程训练中心: "工程训练中心",
  网安学院: "网络空间安全学院",
  灾后重建学院: "灾后重建与管理学院",
  空天学院: "空天科学与工程学院",
  哲学系: "哲学系",
  武装部: "党委武装部",
  国关学院: "国际关系学院",
  计算机教学中心: "计算机基础教学实验中心",
  设备处: "实验室及设备管理处",
  工程设计中心: "工程设计中心",
  就业指导中心: "招生就业处",
  生物治疗国重: "生物治疗国家重点实验室",
  学工部: "党委学生工作部（处）",
  文学院: "文学与新闻学院",
  新传学院: "文学与新闻学院",
  分析测试中心: "分析测试中心",
  人工智能学院: "人工智能学院",
  碳中和未来技术学院: "碳中和未来技术学院",
  古典学系: "古典学系",
  奥克兰学院: "奥克兰学院",
});

const ROMAN_IN_PAREN: Readonly<Record<string, number>> = Object.freeze({
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
});

/**
 * 把教师串拆成 token 列表，返回 `{ tokens, hasPrimary }`。
 *
 * 中文名按空格逐个人拆；连续的拉丁词合并成一个英文名（如 Li Yuniu）。
 */
export function splitTeachers(raw: string): {
  tokens: string[];
  hasPrimary: boolean;
} {
  const normalized = raw.normalize("NFKC");
  const hasPrimary = /[*＊]/.test(normalized);
  let text = normalized.replace(/\*/g, " ").replace(/＊/g, " ");
  text = text.replace(/等\s*$/, "");

  const out: string[] = [];
  for (const segment of text.split(/[，,、;；/]+/)) {
    const buffer: string[] = [];
    for (const token of segment.split(/\s+/)) {
      if (!token) {
        continue;
      }
      if (/[A-Za-z]/.test(token)) {
        // 连续拉丁词先缓存，遇到中文或分隔符时合并为一个英文名。
        buffer.push(token);
      } else {
        if (buffer.length > 0) {
          out.push(buffer.join(" "));
          buffer.length = 0;
        }
        out.push(token);
      }
    }
    if (buffer.length > 0) {
      out.push(buffer.join(" "));
    }
  }
  return { tokens: out.filter((token) => token.length > 0), hasPrimary };
}

/**
 * 近似 Python `str.title()`：以「前一个字符是否带大小写」决定当前字符
 * 大写或小写。姓名归一化只用于拉丁名，中文/空格等非 cased 字符不改变。
 */
function pythonTitle(value: string): string {
  let result = "";
  let previousCased = false;
  for (const char of value) {
    result += previousCased
      ? char.toLocaleLowerCase()
      : char.toLocaleUpperCase();
    previousCased = /[\p{Lu}\p{Ll}\p{Lt}]/u.test(char);
  }
  return result;
}

/** 归一化单个教师名：去 `*`、中文去空格、英文 Title Case、去「老师/教授」后缀。 */
export function normalizeName(token: string): string {
  let text = token.normalize("NFKC").trim();
  text = text.replace(/\*/g, "").replace(/＊/g, "").trim();
  text = text.replace(/等$/, "");
  if (/[A-Za-z]/.test(text)) {
    return pythonTitle(text.replace(/\s+/g, " "));
  }
  text = text.replace(/(老师|教授)$/, "");
  return text.replace(/\s+/g, "");
}

/** 归一化课名：NFKC、全角括号转半角、去空格、统一连字符、括号罗马数字转阿拉伯数字。 */
export function normCourseName(name: string): string {
  let text = name.normalize("NFKC");
  text = text.replace(/（/g, "(").replace(/）/g, ")");
  text = text.replace(/\s+/g, "");
  text = text.replace(/－/g, "-").replace(/—/g, "-").replace(/–/g, "-");
  return text.replace(/\(([IVX]+)\)/g, (match, inner: string) => {
    const value = ROMAN_IN_PAREN[inner];
    return value === undefined ? match : `(${value})`;
  });
}
