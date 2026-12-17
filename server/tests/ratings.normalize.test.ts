import { describe, expect, it } from "vitest";

import {
  CACHE_DEPT_TO_STD,
  normCourseName,
  normalizeName,
  splitTeachers,
} from "../src/ratings/normalize.js";

describe("normCourseName", () => {
  it("全角括号与空格归一化", () => {
    expect(normCourseName("微积分（Ⅰ）-2")).toBe(
      normCourseName("微积分 (I)-2"),
    );
    expect(normCourseName("大学 英语 （1）")).toBe("大学英语(1)");
  });

  it("括号内罗马数字转阿拉伯数字", () => {
    expect(normCourseName("微积分（Ⅰ）")).toBe("微积分(1)");
    expect(normCourseName("高等数学(II)")).toBe("高等数学(2)");
    expect(normCourseName("物理(Ⅲ)")).toBe("物理(3)");
  });

  it("统一连字符变体", () => {
    const expected = "大学英语-2";
    expect(normCourseName("大学英语－2")).toBe(expected);
    expect(normCourseName("大学英语—2")).toBe(expected);
    expect(normCourseName("大学英语–2")).toBe(expected);
  });

  it("保留括号内非罗马内容", () => {
    expect(normCourseName("大学英语（阅读与翻译）-2")).toBe(
      "大学英语(阅读与翻译)-2",
    );
  });

  it("非罗马括号不变", () => {
    expect(normCourseName("体育（篮球）")).toBe("体育(篮球)");
  });
});

describe("splitTeachers", () => {
  it("中文名与主讲标记", () => {
    const { tokens, hasPrimary } = splitTeachers("张三*，李四");
    expect(tokens).toEqual(["张三", "李四"]);
    expect(hasPrimary).toBe(true);
  });

  it("多种分隔符", () => {
    const { tokens, hasPrimary } = splitTeachers("张三、李四;王五/赵六");
    expect(tokens).toEqual(["张三", "李四", "王五", "赵六"]);
    expect(hasPrimary).toBe(false);
  });

  it("连续英文名合并", () => {
    expect(splitTeachers("Li Yuniu").tokens).toEqual(["Li Yuniu"]);
  });

  it("去掉末尾「等」", () => {
    expect(splitTeachers("张三等").tokens).toEqual(["张三"]);
  });

  it("中英混排", () => {
    expect(splitTeachers("张三 Li Yuniu").tokens).toEqual([
      "张三",
      "Li Yuniu",
    ]);
  });

  it("占位 token 由匹配层过滤，拆分本身保留", () => {
    expect(splitTeachers("外聘1").tokens).toEqual(["外聘1"]);
  });
});

describe("normalizeName", () => {
  it("中文后缀与空格", () => {
    expect(normalizeName(" 张三 老师 ")).toBe("张三");
    expect(normalizeName("李四教授")).toBe("李四");
  });

  it("去掉星号", () => {
    expect(normalizeName("王五*")).toBe("王五");
  });

  it("英文 Title Case", () => {
    expect(normalizeName("li yuniu")).toBe("Li Yuniu");
    expect(normalizeName("LI   YUN")).toBe("Li Yun");
  });
});

describe("学院映射", () => {
  it("教务简称映射到标准学院", () => {
    expect(CACHE_DEPT_TO_STD["化工学院"]).toBe("化学工程学院");
    expect(CACHE_DEPT_TO_STD["临床医学院"]).toBe("华西临床医学院");
    expect(CACHE_DEPT_TO_STD["文新学院"]).toBe("文学与新闻学院");
    expect(CACHE_DEPT_TO_STD["数学学院"]).toBe("数学学院");
  });

  it("标准名映射为自身", () => {
    for (const standard of ["外国语学院", "体育学院", "法学院"]) {
      expect(CACHE_DEPT_TO_STD[standard]).toBe(standard);
    }
  });
});
