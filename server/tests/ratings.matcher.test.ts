import { describe, expect, it } from "vitest";

import {
  COURSE_METHOD_EXACT,
  COURSE_METHOD_FUZZY,
  COURSE_METHOD_STRIP,
  COURSE_METHOD_TEACHER_CONTAIN,
  isPlaceholder,
  matchCourse,
  matchTeacher,
  parseTeacherNames,
  resolve,
  sequenceRatio,
  TEACHER_METHOD_EXACT,
  TEACHER_METHOD_NAME,
} from "../src/ratings/matcher.js";
import {
  type JsonObject,
  type RatingsData,
} from "../src/ratings/loader.js";

interface CourseStub {
  id: string;
  name: string;
}

function teacherStub(
  key: string,
  name: string,
  college: string,
  courses: CourseStub[],
  evaluations = 1,
): JsonObject {
  return {
    key,
    name,
    college,
    same_name_group: name,
    aliases: [name],
    course_ids: courses.map((course) => course.id),
    courses,
    stats: {
      course_count: courses.length,
      evaluation_count: evaluations,
      avg_rate: 4.0,
    },
    evaluation_ids: Array.from(
      { length: evaluations },
      (_unused, index) => `${key}-e${index}`,
    ),
  };
}

function courseStub(
  key: string,
  displayName: string,
  courseId: string,
  teachers: JsonObject[] = [],
  evaluations = 1,
): JsonObject {
  return {
    key,
    display_name: displayName,
    base_name: key,
    course_ids: [courseId],
    course_count: 1,
    teachers,
    stats: {
      course_count: 1,
      evaluation_count: evaluations,
      avg_rate: 4.0,
    },
    evaluation_ids: Array.from(
      { length: evaluations },
      (_unused, index) => `${key}-e${index}`,
    ),
  };
}

function makeData(
  teachers: JsonObject[],
  courses: JsonObject[],
): RatingsData {
  const teachersByName = new Map<string, JsonObject[]>();
  for (const teacher of teachers) {
    const name = String(teacher.name ?? "");
    const existing = teachersByName.get(name);
    if (existing) {
      existing.push(teacher);
    } else {
      teachersByName.set(name, [teacher]);
    }
  }
  return {
    manifest: { schema_version: 1 },
    schema_version: 1,
    generated_at: "",
    source: "",
    counts: {
      teachers: teachers.length,
      courses: courses.length,
      evaluations: 0,
    },
    teachers,
    courses,
    teachers_by_key: new Map(
      teachers.map((teacher) => [String(teacher.key), teacher]),
    ),
    teachers_by_name: teachersByName,
    courses_by_key: new Map(
      courses.map((course) => [String(course.key), course]),
    ),
    evals_by_id: new Map(),
    evals_by_teacher_key: new Map(),
    evals_by_course_key: new Map(),
  };
}

function dataset(): RatingsData {
  const wu = teacherStub(
    "吴永超|马克思主义学院",
    "吴永超",
    "马克思主义学院",
    [{ id: "c-mx", name: "习近平新时代中国特色社会主义思想概论" }],
    3,
  );
  const wang = teacherStub(
    "王五|马克思主义学院",
    "王五",
    "马克思主义学院",
    [{ id: "c-modern", name: "中国近现代史纲要" }],
    3,
  );
  const li = teacherStub(
    "李四|体育学院",
    "李四",
    "体育学院",
    [{ id: "c-basket", name: "篮球" }],
    4,
  );
  const zhangMath = teacherStub(
    "张三|数学学院",
    "张三",
    "数学学院",
    [{ id: "c-math", name: "高等数学(1)" }],
    10,
  );
  const zhangPhysics = teacherStub(
    "张三|物理学院",
    "张三",
    "物理学院",
    [{ id: "c-phy", name: "大学物理(1)" }],
    2,
  );
  const zhao = teacherStub(
    "赵六|物理学院",
    "赵六",
    "物理学院",
    [{ id: "c-phy-exp", name: "大学物理实验(1)" }],
    2,
  );
  const qian = teacherStub(
    "钱七|华西基础医学与法医学院",
    "钱七",
    "华西基础医学与法医学院",
    [{ id: "c-forensic", name: "法医学" }],
    2,
  );

  const courses = [
    courseStub(
      "习近平新时代中国特色社会主义思想概论",
      "习近平新时代中国特色社会主义思想概论",
      "c-mx",
      [{ key: wu.key, name: "吴永超", college: "马克思主义学院" }],
      3,
    ),
    courseStub(
      "中国近现代史纲要",
      "中国近现代史纲要",
      "c-modern",
      [{ key: wang.key, name: "王五", college: "马克思主义学院" }],
      3,
    ),
    courseStub(
      "篮球",
      "篮球",
      "c-basket",
      [{ key: li.key, name: "李四", college: "体育学院" }],
      4,
    ),
    courseStub(
      "高等数学(1)",
      "高等数学（Ⅰ）",
      "c-math",
      [{ key: zhangMath.key, name: "张三", college: "数学学院" }],
      10,
    ),
    courseStub(
      "大学物理(1)",
      "大学物理（Ⅰ）",
      "c-phy",
      [{ key: zhangPhysics.key, name: "张三", college: "物理学院" }],
      2,
    ),
    courseStub(
      "大学物理实验(1)",
      "大学物理实验（Ⅰ）",
      "c-phy-exp",
      [{ key: zhao.key, name: "赵六", college: "物理学院" }],
      2,
    ),
    courseStub(
      "法医学",
      "法医学",
      "c-forensic",
      [{ key: qian.key, name: "钱七", college: "华西基础医学与法医学院" }],
      2,
    ),
  ];

  return makeData(
    [wu, wang, li, zhangMath, zhangPhysics, zhao, qian],
    courses,
  );
}

describe("教师匹配", () => {
  const data = dataset();

  it("精确命中 姓名|学院", () => {
    const [profile, method] = matchTeacher(
      data,
      "吴永超*",
      "马克思主义学院",
    );
    expect(profile?.key).toBe("吴永超|马克思主义学院");
    expect(method).toBe(TEACHER_METHOD_EXACT);
  });

  it("无学院时同名唯一采用", () => {
    const [profile, method] = matchTeacher(data, "吴永超", "");
    expect(profile?.key).toBe("吴永超|马克思主义学院");
    expect(method).toBe(TEACHER_METHOD_NAME);
  });

  it("同名多档优先同学院", () => {
    const [profile, method] = matchTeacher(data, "张三", "物理学院");
    expect(profile?.key).toBe("张三|物理学院");
    expect(method).toBe(TEACHER_METHOD_EXACT);
  });

  it("同名多档无学院时取评价数最多", () => {
    const [profile, method] = matchTeacher(data, "张三", "");
    expect(profile?.key).toBe("张三|数学学院");
    expect(method).toBe(TEACHER_METHOD_NAME);
  });

  it("院系简称映射", () => {
    const [profile, method] = matchTeacher(data, "钱七", "基法学院");
    expect(profile?.key).toBe("钱七|华西基础医学与法医学院");
    expect(method).toBe(TEACHER_METHOD_EXACT);
  });

  it("占位教师名被过滤", () => {
    expect(parseTeacherNames("外聘1")).toEqual([]);
    expect(parseTeacherNames("张三*, 外聘3")).toEqual(["张三"]);
    expect(isPlaceholder("外聘2")).toBe(true);
    expect(isPlaceholder("张三")).toBe(false);
    const [profile, method] = matchTeacher(data, "外聘1", "体育学院");
    expect(profile).toBeNull();
    expect(method).toBeNull();
  });

  it("未知教师", () => {
    const [profile, method] = matchTeacher(data, "不存在", "数学学院");
    expect(profile).toBeNull();
    expect(method).toBeNull();
  });
});

describe("课程匹配", () => {
  const data = dataset();

  it("归一化课名精确命中", () => {
    const [profile, method] = matchCourse(
      data,
      "习近平新时代中国特色社会主义思想概论",
      null,
    );
    expect(profile?.key).toBe("习近平新时代中国特色社会主义思想概论");
    expect(method).toBe(COURSE_METHOD_EXACT);
  });

  it("全角罗马数字归一化后命中", () => {
    const [profile, method] = matchCourse(data, "高等数学（Ⅰ）", null);
    expect(profile?.key).toBe("高等数学(1)");
    expect(method).toBe(COURSE_METHOD_EXACT);
  });

  it("体育前缀剥离", () => {
    const [li] = matchTeacher(data, "李四", "体育学院");
    const [profile, method] = matchCourse(data, "体育-2篮球", li);
    expect(profile?.key).toBe("篮球");
    expect(method).toBe(COURSE_METHOD_STRIP);
  });

  it("教师课程互相包含", () => {
    const [zhao] = matchTeacher(data, "赵六", "物理学院");
    const [profile, method] = matchCourse(
      data,
      "大学物理实验",
      zhao,
    );
    expect(profile?.key).toBe("大学物理实验(1)");
    expect(method).toBe(COURSE_METHOD_TEACHER_CONTAIN);
  });

  it("fuzzy 仅在教师匹配后启用", () => {
    const [noTeacherProfile, noTeacherMethod] = matchCourse(
      data,
      "中国近代史纲要",
      null,
    );
    expect(noTeacherProfile).toBeNull();
    expect(noTeacherMethod).toBeNull();

    const [wang] = matchTeacher(data, "王五", "马克思主义学院");
    const [profile, method] = matchCourse(
      data,
      "中国近代史纲要",
      wang,
    );
    expect(profile?.key).toBe("中国近现代史纲要");
    expect(method).toBe(COURSE_METHOD_FUZZY);
  });

  it("未命中课程", () => {
    const [profile, method] = matchCourse(data, "不存在的课程", null);
    expect(profile).toBeNull();
    expect(method).toBeNull();
  });
});

describe("resolve", () => {
  const data = dataset();

  it("精确解析", () => {
    const result = resolve(
      data,
      "习近平新时代中国特色社会主义思想概论",
      "吴永超*",
      "马克思主义学院",
    );
    expect(result.matched).toBe(true);
    expect(result.teacher?.key).toBe("吴永超|马克思主义学院");
    expect(result.teacher_method).toBe(TEACHER_METHOD_EXACT);
    expect(result.course?.key).toBe(
      "习近平新时代中国特色社会主义思想概论",
    );
    expect(result.course_method).toBe(COURSE_METHOD_EXACT);
  });

  it("仅命中课程", () => {
    const result = resolve(
      data,
      "习近平新时代中国特色社会主义思想概论",
      "未知教师",
      "马克思主义学院",
    );
    expect(result.matched).toBe(true);
    expect(result.teacher).toBeNull();
    expect(result.teacher_method).toBeNull();
    expect(result.course_method).toBe(COURSE_METHOD_EXACT);
  });

  it("体育前缀解析", () => {
    const result = resolve(data, "体育-2篮球", "李四*", "体育学院");
    expect(result.matched).toBe(true);
    expect(result.teacher?.key).toBe("李四|体育学院");
    expect(result.course?.key).toBe("篮球");
    expect(result.course_method).toBe(COURSE_METHOD_STRIP);
  });

  it("同名跨学院解析", () => {
    const physics = resolve(data, "大学物理（Ⅰ）", "张三*", "物理学院");
    expect(physics.teacher?.key).toBe("张三|物理学院");

    const math = resolve(data, "高等数学（Ⅰ）", "张三*", "数学学院");
    expect(math.teacher?.key).toBe("张三|数学学院");
  });

  it("占位教师仍可命中课程", () => {
    const result = resolve(data, "篮球", "外聘1", "体育学院");
    expect(result.matched).toBe(true);
    expect(result.teacher).toBeNull();
    expect(result.course?.key).toBe("篮球");
  });

  it("无数据返回空结果", () => {
    const result = resolve(null, "篮球", "李四", "体育学院");
    expect(result.matched).toBe(false);
    expect(result.teacher).toBeNull();
    expect(result.course).toBeNull();
    expect(result.teacher_method).toBeNull();
    expect(result.course_method).toBeNull();
  });
});

describe("difflib 相似度", () => {
  it("相同字符串为 1", () => {
    expect(sequenceRatio("高等数学", "高等数学")).toBe(1);
  });

  it("课程名近似度达到 fuzzy 阈值", () => {
    expect(sequenceRatio("中国近代史纲要", "中国近现代史纲要")).toBeGreaterThanOrEqual(0.9);
  });
});
