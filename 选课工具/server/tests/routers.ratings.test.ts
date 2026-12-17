import { createHash, randomBytes } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { zipSync, type Zippable } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { settings } from "../src/config.js";
import { ratingsRoutes } from "../src/routers/ratings.js";
import {
  ALLOWED_FILES,
  RatingsStore,
} from "../src/ratings/store.js";

const APPROVED_FILES = new Set([
  "manifest.json",
  "teachers.jsonl",
  "courses.jsonl",
  "evaluations.jsonl",
]);

const ONE_MB = 1024 * 1024;
const BIG_EVALUATION_COUNT = 500;

type AnyObject = Record<string, any>;

interface ApiBody {
  success: boolean;
  data: any;
  error?: string;
}

interface ZipEntryOptions {
  os?: number;
  attrs?: number;
}

interface DatasetParts {
  manifest: AnyObject;
  files: Record<string, string>;
}

let tempDir: string;
let app: FastifyInstance;
let store: RatingsStore;
let base: string;
let stateFile: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "scu-ratings-api-"));
  base = join(tempDir, "ratings");
  stateFile = join(tempDir, "ratings.json");
  settings.ratingsMaxZipMb = 50;

  store = new RatingsStore({ baseDir: base });
  store.reset();

  // 与生产一致：multipart 不配置全局 limits，默认 fileSize 等于 Fastify
  // bodyLimit（1 MB）。大于 1 MB 的合法 zip 必须靠路由内的单请求 fileSize
  // 才能完整读取，否则会被截断——这是本文件大文件回归用例的前提。
  app = Fastify({ logger: false });
  await app.register(multipart);
  await app.register(ratingsRoutes, { prefix: "/api", store });
  await app.ready();
});

afterEach(async () => {
  await app?.close();
  await rm(tempDir, { recursive: true, force: true });
});

// ── 数据与 zip 构造 ──────────────────────────────────────────

function jsonl(rows: unknown[]): string {
  return rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}

function countRows(content: string): number {
  return content
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== "").length;
}

function parts(
  source = "测试数据",
  generatedAt = "2026-12-16T07:08:34",
): DatasetParts {
  const teachers = [
    {
      key: "张三|数学学院",
      name: "张三",
      college: "数学学院",
      course_ids: ["c1"],
      stats: { evaluation_count: 1, avg_rate: 5.0 },
      evaluation_ids: ["e1"],
    },
    {
      key: "李四|数学学院",
      name: "李四",
      college: "数学学院",
      course_ids: ["c2"],
      stats: { evaluation_count: 1, avg_rate: 3.0 },
      evaluation_ids: ["e2"],
    },
  ];
  const courses = [
    {
      key: "微积分(1)",
      display_name: "微积分（Ⅰ）",
      base_name: "微积分",
      course_ids: ["c1"],
      course_count: 1,
      teachers: [
        { key: "张三|数学学院", name: "张三", college: "数学学院" },
      ],
      stats: { evaluation_count: 1, avg_rate: 5.0 },
      evaluation_ids: ["e1"],
    },
  ];
  const evaluations = [
    {
      id: "e1",
      course_id: "c1",
      course_name: "微积分（Ⅰ）",
      course_name_norm: "微积分(1)",
      teacher_keys: ["张三|数学学院"],
      rate: 5.0,
      description: "讲得很好",
      joint_course: false,
    },
    {
      id: "e2",
      course_id: "c2",
      course_name: "线性代数",
      course_name_norm: "线性代数",
      teacher_keys: ["张三|数学学院", "李四|数学学院"],
      rate: 3.0,
      description: "一般",
      joint_course: true,
    },
  ];
  const files: Record<string, string> = {
    "teachers.jsonl": jsonl(teachers),
    "courses.jsonl": jsonl(courses),
    "evaluations.jsonl": jsonl(evaluations),
  };
  const manifest: AnyObject = {
    schema_version: 1,
    generated_at: generatedAt,
    source,
    counts: { teachers: 2, courses: 1, evaluations: 2 },
    files: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        {
          rows: countRows(content),
          sha256: createHash("sha256")
            .update(content, "utf8")
            .digest("hex"),
        },
      ]),
    ),
  };
  return { manifest, files };
}

function richParts(
  generatedAt = "2026-12-16T07:08:34",
): DatasetParts {
  const mxIds = [1, 2, 3].map((index) => `e-mx-${index}`);
  const mathIds = Array.from({ length: 25 }, (_unused, index) => `e-math-${index + 1}`);
  const phyIds = [1, 2].map((index) => `e-phy-${index}`);
  const basketIds = [1, 2, 3, 4].map((index) => `e-basket-${index}`);

  const wuCourse = {
    id: "c-mx",
    name: "习近平新时代中国特色社会主义思想概论",
    campus: "江安",
    category: 33,
    rate: 4.0,
  };
  const teachers = [
    {
      key: "吴永超|马克思主义学院",
      name: "吴永超",
      college: "马克思主义学院",
      same_name_group: "吴永超",
      aliases: ["吴永超"],
      course_ids: ["c-mx"],
      courses: [wuCourse],
      stats: {
        course_count: 1,
        evaluation_count: 3,
        independent_eval_count: 3,
        joint_eval_count: 0,
        avg_rate: 4.333,
        avg_rate_independent: 4.333,
        rate_dist: { "4.0": 2, "5.0": 1 },
        check_dist: { "10": 1, "80": 1, "90": 1 },
        score_dist: { "40": 1, "50": 2 },
        exam_dist: { "10": 2, "20": 1 },
        campuses: ["江安"],
        categories: [33],
      },
      evaluation_ids: mxIds,
    },
    {
      key: "张三|数学学院",
      name: "张三",
      college: "数学学院",
      same_name_group: "张三",
      aliases: ["张三"],
      course_ids: ["c-math"],
      courses: [
        {
          id: "c-math",
          name: "高等数学(1)",
          campus: "江安",
          category: 34,
          rate: 4.2,
        },
      ],
      stats: {
        course_count: 1,
        evaluation_count: 25,
        avg_rate: 4.2,
        rate_dist: { "4.0": 25 },
      },
      evaluation_ids: mathIds,
    },
    {
      key: "张三|物理学院",
      name: "张三",
      college: "物理学院",
      same_name_group: "张三",
      aliases: ["张三"],
      course_ids: ["c-phy"],
      courses: [
        {
          id: "c-phy",
          name: "大学物理(1)",
          campus: "江安",
          category: 34,
          rate: 4.0,
        },
      ],
      stats: {
        course_count: 1,
        evaluation_count: 2,
        avg_rate: 4.0,
        rate_dist: { "4.0": 2 },
      },
      evaluation_ids: phyIds,
    },
    {
      key: "李四|体育学院",
      name: "李四",
      college: "体育学院",
      same_name_group: "李四",
      aliases: ["李四"],
      course_ids: ["c-basket"],
      courses: [
        {
          id: "c-basket",
          name: "篮球",
          campus: "江安",
          category: 32,
          rate: 4.5,
        },
      ],
      stats: {
        course_count: 1,
        evaluation_count: 4,
        avg_rate: 4.5,
        rate_dist: { "4.0": 1, "5.0": 3 },
      },
      evaluation_ids: basketIds,
    },
  ];

  const courses = [
    {
      key: "习近平新时代中国特色社会主义思想概论",
      display_name: "习近平新时代中国特色社会主义思想概论",
      base_name: "习近平新时代中国特色社会主义思想概论",
      course_ids: ["c-mx"],
      course_count: 2,
      teachers: [
        {
          key: "吴永超|马克思主义学院",
          name: "吴永超",
          college: "马克思主义学院",
        },
      ],
      campuses: ["江安"],
      categories: [33],
      stats: {
        evaluation_count: 3,
        avg_rate: 4.333,
        rate_dist: { "4.0": 2, "5.0": 1 },
        check_dist: { "10": 1, "80": 1, "90": 1 },
        score_dist: { "40": 1, "50": 2 },
        exam_dist: { "10": 2, "20": 1 },
      },
      evaluation_ids: mxIds,
    },
    {
      key: "高等数学(1)",
      display_name: "高等数学（Ⅰ）",
      base_name: "高等数学",
      course_ids: ["c-math"],
      course_count: 1,
      teachers: [
        { key: "张三|数学学院", name: "张三", college: "数学学院" },
      ],
      campuses: ["江安"],
      categories: [34],
      stats: {
        evaluation_count: 25,
        avg_rate: 4.2,
        rate_dist: { "4.0": 25 },
      },
      evaluation_ids: mathIds,
    },
    {
      key: "大学物理(1)",
      display_name: "大学物理（Ⅰ）",
      base_name: "大学物理",
      course_ids: ["c-phy"],
      course_count: 1,
      teachers: [
        { key: "张三|物理学院", name: "张三", college: "物理学院" },
      ],
      campuses: ["江安"],
      categories: [34],
      stats: {
        evaluation_count: 2,
        avg_rate: 4.0,
        rate_dist: { "4.0": 2 },
      },
      evaluation_ids: phyIds,
    },
    {
      key: "篮球",
      display_name: "篮球",
      base_name: "篮球",
      course_ids: ["c-basket"],
      course_count: 1,
      teachers: [
        { key: "李四|体育学院", name: "李四", college: "体育学院" },
      ],
      campuses: ["江安"],
      categories: [32],
      stats: {
        evaluation_count: 4,
        avg_rate: 4.5,
        rate_dist: { "4.0": 1, "5.0": 3 },
      },
      evaluation_ids: basketIds,
    },
  ];

  const evaluations: AnyObject[] = [];
  mxIds.forEach((evalId, index) => {
    evaluations.push({
      id: evalId,
      course_id: "c-mx",
      course_name: "习近平新时代中国特色社会主义思想概论",
      course_name_norm: "习近平新时代中国特色社会主义思想概论",
      teacher_keys: ["吴永超|马克思主义学院"],
      college_norm: "马克思主义学院",
      campus: "江安",
      rate: index === 0 ? 5.0 : 4.0,
      check_probability: [10, 80, 90][index],
      score: [50, 50, 40][index],
      exam_method: [20, 10, 10][index],
      description: `吴永超评价 ${index + 1}`,
      created_at: `2026-07-${String(10 + index).padStart(2, "0")}T10:00:00+08:00`,
      status: 90,
      extras: {},
      joint_course: false,
    });
  });
  mathIds.forEach((evalId, index) => {
    evaluations.push({
      id: evalId,
      course_id: "c-math",
      course_name: "高等数学（Ⅰ）",
      course_name_norm: "高等数学(1)",
      teacher_keys: ["张三|数学学院"],
      college_norm: "数学学院",
      campus: "江安",
      rate: 4.0,
      check_probability: 20,
      score: 50,
      exam_method: 20,
      description: `数学评价 ${index + 1}`,
      created_at: `2026-03-${String(index + 1).padStart(2, "0")}T10:00:00+08:00`,
      status: 90,
      extras: {},
      joint_course: false,
    });
  });
  phyIds.forEach((evalId, index) => {
    evaluations.push({
      id: evalId,
      course_id: "c-phy",
      course_name: "大学物理（Ⅰ）",
      course_name_norm: "大学物理(1)",
      teacher_keys: ["张三|物理学院"],
      college_norm: "物理学院",
      campus: "江安",
      rate: 4.0,
      check_probability: 20,
      score: 50,
      exam_method: 20,
      description: `物理评价 ${index + 1}`,
      created_at: `2026-04-${String(index + 1).padStart(2, "0")}T10:00:00+08:00`,
      status: 90,
      extras: {},
      joint_course: false,
    });
  });
  basketIds.forEach((evalId, index) => {
    evaluations.push({
      id: evalId,
      course_id: "c-basket",
      course_name: "篮球",
      course_name_norm: "篮球",
      teacher_keys: ["李四|体育学院"],
      college_norm: "体育学院",
      campus: "江安",
      rate: index === 0 ? 4.0 : 5.0,
      check_probability: 90,
      score: 50,
      exam_method: 10,
      description: `篮球评价 ${index + 1}`,
      created_at: `2026-05-${String(index + 1).padStart(2, "0")}T10:00:00+08:00`,
      status: 90,
      extras: {},
      joint_course: false,
    });
  });

  const files: Record<string, string> = {
    "teachers.jsonl": jsonl(teachers),
    "courses.jsonl": jsonl(courses),
    "evaluations.jsonl": jsonl(evaluations),
  };
  const manifest: AnyObject = {
    schema_version: 1,
    generated_at: generatedAt,
    source: "合成测试数据",
    counts: {
      teachers: teachers.length,
      courses: courses.length,
      evaluations: evaluations.length,
    },
    files: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        {
          rows: countRows(content),
          sha256: createHash("sha256")
            .update(content, "utf8")
            .digest("hex"),
        },
      ]),
    ),
  };
  return { manifest, files };
}

type ZipValue = Uint8Array | [Uint8Array, ZipEntryOptions];

function makeZip(entries: Record<string, string | ZipValue>): Uint8Array {
  const encoder = new TextEncoder();
  const input: Record<string, any> = {};
  for (const [name, content] of Object.entries(entries)) {
    input[name] =
      typeof content === "string" ? encoder.encode(content) : content;
  }
  return zipSync(input as Zippable);
}

function buildZip(
  manifest: AnyObject,
  files: Record<string, string>,
  extra: Record<string, string | ZipValue> = {},
): Uint8Array {
  return makeZip({
    "manifest.json": JSON.stringify(manifest),
    ...files,
    ...extra,
  });
}

function validZip(
  source = "测试数据",
  generatedAt = "2026-12-16T07:08:34",
): Uint8Array {
  const { manifest, files } = parts(source, generatedAt);
  return buildZip(manifest, files);
}

function richZip(): Uint8Array {
  const { manifest, files } = richParts();
  return buildZip(manifest, files);
}

/**
 * 构造一个压缩后仍大于 1 MB 的合法数据集：数量、字段、sha256 与行数都满足
 * loader 校验；评价正文使用高熵随机内容，避免 deflate 把体积压到 1 MB 以下。
 */
function bigParts(): DatasetParts {
  const teacherKey = "王五|计算机学院";
  const courseKey = "数据结构";
  const evaluationIds = Array.from(
    { length: BIG_EVALUATION_COUNT },
    (_unused, index) => `e-big-${index + 1}`,
  );
  const teachers = [
    {
      key: teacherKey,
      name: "王五",
      college: "计算机学院",
      course_ids: ["c-big"],
      stats: {
        evaluation_count: BIG_EVALUATION_COUNT,
        avg_rate: 4.5,
      },
      evaluation_ids: evaluationIds,
    },
  ];
  const courses = [
    {
      key: courseKey,
      display_name: courseKey,
      base_name: courseKey,
      course_ids: ["c-big"],
      course_count: 1,
      teachers: [
        { key: teacherKey, name: "王五", college: "计算机学院" },
      ],
      stats: {
        evaluation_count: BIG_EVALUATION_COUNT,
        avg_rate: 4.5,
      },
      evaluation_ids: evaluationIds,
    },
  ];
  const evaluations = evaluationIds.map((id) => ({
    id,
    course_id: "c-big",
    course_name: courseKey,
    course_name_norm: courseKey,
    teacher_keys: [teacherKey],
    rate: 4.5,
    description: randomBytes(4096).toString("base64"),
    joint_course: false,
  }));

  const files: Record<string, string> = {
    "teachers.jsonl": jsonl(teachers),
    "courses.jsonl": jsonl(courses),
    "evaluations.jsonl": jsonl(evaluations),
  };
  const manifest: AnyObject = {
    schema_version: 1,
    generated_at: "2026-12-16T07:08:34",
    source: "大文件合成测试数据",
    counts: {
      teachers: teachers.length,
      courses: courses.length,
      evaluations: evaluations.length,
    },
    files: Object.fromEntries(
      Object.entries(files).map(([name, content]) => [
        name,
        {
          rows: countRows(content),
          sha256: createHash("sha256")
            .update(content, "utf8")
            .digest("hex"),
        },
      ]),
    ),
  };
  return { manifest, files };
}

function bigZip(): Uint8Array {
  const { manifest, files } = bigParts();
  return buildZip(manifest, files);
}

// ── 请求辅助 ─────────────────────────────────────────────────

function multipartPayload(
  filename: string,
  content: Uint8Array,
): { payload: Buffer; contentType: string } {
  const boundary = `----scuRatingsBoundary${content.length}`;
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      "Content-Type: application/zip\r\n\r\n",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, Buffer.from(content), tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function apiBody(response: { json: () => unknown }): ApiBody {
  return response.json() as ApiBody;
}

async function importBytes(
  content: Uint8Array,
  filename = "ratings.zip",
): Promise<{ statusCode: number; body: ApiBody }> {
  const { payload, contentType } = multipartPayload(filename, content);
  const response = await app.inject({
    method: "POST",
    url: "/api/ratings/import",
    headers: { "content-type": contentType },
    payload,
  });
  return { statusCode: response.statusCode, body: apiBody(response) };
}

async function status(): Promise<any> {
  const response = await app.inject({
    method: "GET",
    url: "/api/ratings/status",
  });
  expect(response.statusCode).toBe(200);
  return apiBody(response).data;
}

async function searchTeachers(
  q = "",
  params: Record<string, string | number> = {},
): Promise<any> {
  const query = new URLSearchParams({ q });
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const response = await app.inject({
    method: "GET",
    url: `/api/ratings/teachers?${query.toString()}`,
  });
  expect(response.statusCode).toBe(200);
  return apiBody(response).data;
}

async function searchCourses(
  q = "",
  params: Record<string, string | number> = {},
): Promise<any> {
  const query = new URLSearchParams({ q });
  for (const [key, value] of Object.entries(params)) {
    query.set(key, String(value));
  }
  const response = await app.inject({
    method: "GET",
    url: `/api/ratings/courses?${query.toString()}`,
  });
  expect(response.statusCode).toBe(200);
  return apiBody(response).data;
}

async function teacherDetail(
  key: string,
  params: Record<string, string | number> = {},
): Promise<{ statusCode: number; body: ApiBody }> {
  const query = new URLSearchParams({ key });
  for (const [name, value] of Object.entries(params)) {
    query.set(name, String(value));
  }
  const response = await app.inject({
    method: "GET",
    url: `/api/ratings/teachers/detail?${query.toString()}`,
  });
  return { statusCode: response.statusCode, body: apiBody(response) };
}

async function courseDetail(
  key: string,
  params: Record<string, string | number> = {},
): Promise<{ statusCode: number; body: ApiBody }> {
  const query = new URLSearchParams({ key });
  for (const [name, value] of Object.entries(params)) {
    query.set(name, String(value));
  }
  const response = await app.inject({
    method: "GET",
    url: `/api/ratings/courses/detail?${query.toString()}`,
  });
  return { statusCode: response.statusCode, body: apiBody(response) };
}

async function importRich(): Promise<void> {
  const response = await importBytes(richZip());
  expect(response.statusCode).toBe(200);
}

// ── 搜索 ─────────────────────────────────────────────────────

describe("教师搜索", () => {
  beforeEach(async () => {
    await importRich();
  });

  it("按姓名搜索", async () => {
    const data = await searchTeachers("吴永超");
    expect(data.total).toBe(1);
    const teacher = data.items[0];
    expect(teacher.key).toBe("吴永超|马克思主义学院");
    expect(teacher.avg_rate).toBe(4.333);
    expect(teacher.evaluation_count).toBe(3);
    expect(teacher.check_dist).toEqual({ "10": 1, "80": 1, "90": 1 });
    expect(teacher.score_dist).toEqual({ "40": 1, "50": 2 });
  });

  it("同名返回两个学院", async () => {
    const data = await searchTeachers("张三");
    expect(data.total).toBe(2);
    const keys = new Set(
      data.items.map((item: AnyObject) => item.key),
    );
    expect(keys).toEqual(
      new Set(["张三|数学学院", "张三|物理学院"]),
    );
  });

  it("空查询列出全部", async () => {
    const data = await searchTeachers();
    expect(data.total).toBe(4);
    expect(data.limit).toBe(20);
  });

  it("分页不重叠", async () => {
    const first = await searchTeachers("", { limit: 2, offset: 0 });
    expect(first.items).toHaveLength(2);
    const second = await searchTeachers("", { limit: 2, offset: 2 });
    expect(second.items).toHaveLength(2);
    const firstKeys = new Set(
      first.items.map((item: AnyObject) => item.key),
    );
    const secondKeys = new Set(
      second.items.map((item: AnyObject) => item.key),
    );
    for (const key of firstKeys) {
      expect(secondKeys.has(key)).toBe(false);
    }
  });
});

describe("课程搜索", () => {
  beforeEach(async () => {
    await importRich();
  });

  it("按课名搜索", async () => {
    const data = await searchCourses("习近平");
    expect(data.total).toBe(1);
    const course = data.items[0];
    expect(course.key).toBe("习近平新时代中国特色社会主义思想概论");
    expect(course.avg_rate).toBe(4.333);
    expect(course.evaluation_count).toBe(3);
  });

  it("全角罗马数字归一化", async () => {
    const data = await searchCourses("高等数学（Ⅰ）");
    expect(data.total).toBe(1);
    expect(data.items[0].key).toBe("高等数学(1)");
  });

  it("未知课程返回空", async () => {
    const data = await searchCourses("不存在的课程");
    expect(data.total).toBe(0);
    expect(data.items).toEqual([]);
  });
});

// ── 详情 ─────────────────────────────────────────────────────

describe("详情", () => {
  beforeEach(async () => {
    await importRich();
  });

  it("教师详情含档案与评价", async () => {
    const { statusCode, body } = await teacherDetail(
      "吴永超|马克思主义学院",
    );
    expect(statusCode).toBe(200);
    const detail = body.data;
    expect(detail.name).toBe("吴永超");
    expect(detail.college).toBe("马克思主义学院");
    expect(detail.avg_rate).toBe(4.333);
    expect(detail.courses).toHaveLength(1);
    expect(detail.evaluations.total).toBe(3);
    expect(detail.evaluations.items).toHaveLength(3);
    expect(detail.evaluations.items[0]).toHaveProperty("description");
    expect(detail.evaluations.items[0]).not.toHaveProperty("owner");
    expect(detail).not.toHaveProperty("evaluation_ids");
    expect(detail).not.toHaveProperty("manifest");
  });

  it("课程详情分页", async () => {
    const { statusCode, body } = await courseDetail(
      "高等数学(1)",
      { limit: 20, offset: 0 },
    );
    expect(statusCode).toBe(200);
    const detail = body.data;
    expect(detail.key).toBe("高等数学(1)");
    expect(detail.display_name).toBe("高等数学（Ⅰ）");
    expect(detail.evaluations.total).toBe(25);
    expect(detail.evaluations.items).toHaveLength(20);
    expect(detail.evaluations.limit).toBe(20);

    const page2 = await courseDetail("高等数学(1)", {
      limit: 10,
      offset: 20,
    });
    expect(page2.statusCode).toBe(200);
    const second = page2.body.data;
    expect(second.evaluations.total).toBe(25);
    expect(second.evaluations.items).toHaveLength(5);
    expect(second.evaluations.offset).toBe(20);
  });

  it("课程详情不泄露考勤字段与评价者身份", async () => {
    const { body } = await courseDetail("篮球");
    const detail = body.data;
    expect(detail).not.toHaveProperty("check_frequency");
    expect(detail.evaluations.items[0]).not.toHaveProperty("owner");
  });

  it("未知 key 返回可读 404", async () => {
    const { statusCode, body } = await teacherDetail("不存在|无");
    expect(statusCode).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error).toContain("未找到");
  });

  it("limit 被限制到 100", async () => {
    const { body } = await courseDetail("高等数学(1)", { limit: 500 });
    expect(body.data.evaluations.limit).toBe(100);
  });

  it("含 | 的 key 走查询参数", async () => {
    const { statusCode, body } = await teacherDetail(
      "吴永超|马克思主义学院",
    );
    expect(statusCode).toBe(200);
    expect(body.data.key).toBe("吴永超|马克思主义学院");
  });
});

// ── 匹配 ─────────────────────────────────────────────────────

describe("resolve API", () => {
  beforeEach(async () => {
    await importRich();
  });

  it("精确解析", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "习近平新时代中国特色社会主义思想概论",
        teacher: "吴永超*",
        department: "马克思主义学院",
      },
    });
    expect(response.statusCode).toBe(200);
    const data = apiBody(response).data;
    expect(data.matched).toBe(true);
    expect(data.teacher.key).toBe("吴永超|马克思主义学院");
    expect(data.teacher.avg_rate).toBe(4.333);
    expect(data.course.key).toBe("习近平新时代中国特色社会主义思想概论");
    expect(data.match).toEqual({
      teacher_method: "exact",
      course_method: "exact",
    });
    expect(data).not.toHaveProperty("evaluations");
    expect(data.teacher).not.toHaveProperty("evaluations");
  });

  it("体育前缀", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "体育-2篮球",
        teacher: "李四*",
        department: "体育学院",
      },
    });
    const data = apiBody(response).data;
    expect(data.matched).toBe(true);
    expect(data.course.key).toBe("篮球");
    expect(data.match.course_method).toBe("strip");
  });

  it("同名跨学院", async () => {
    const physics = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "大学物理（Ⅰ）",
        teacher: "张三*",
        department: "物理学院",
      },
    });
    expect(apiBody(physics).data.teacher.key).toBe("张三|物理学院");

    const math = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "高等数学（Ⅰ）",
        teacher: "张三*",
        department: "数学学院",
      },
    });
    expect(apiBody(math).data.teacher.key).toBe("张三|数学学院");
  });

  it("批量解析", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve-batch",
      payload: {
        items: [
          {
            course_code: "MATH101",
            seq_code: "01",
            course_name: "高等数学（Ⅰ）",
            teacher: "张三*",
            department: "数学学院",
          },
          {
            course_code: "SPORT02",
            seq_code: "03",
            course_name: "体育-2篮球",
            teacher: "李四*",
            department: "体育学院",
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const items = apiBody(response).data.items;
    expect(items).toHaveLength(2);
    expect(items[0].course_code).toBe("MATH101");
    expect(items[0].seq_code).toBe("01");
    expect(items[0].matched).toBe(true);
    expect(items[0].course.key).toBe("高等数学(1)");
    expect(items[1].course_code).toBe("SPORT02");
    expect(items[1].course.key).toBe("篮球");
    expect(items[0]).not.toHaveProperty("evaluations");
  });

  it("批量空列表", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve-batch",
      payload: { items: [] },
    });
    expect(apiBody(response).data.items).toEqual([]);
  });
});

// ── 未启用语义 ───────────────────────────────────────────────

describe("未启用数据", () => {
  it("导入前搜索返回空列表", async () => {
    const teacherData = await searchTeachers();
    expect(teacherData.items).toEqual([]);
    expect(teacherData.total).toBe(0);
    const courseData = await searchCourses();
    expect(courseData.items).toEqual([]);
    expect(courseData.total).toBe(0);
  });

  it("导入前 resolve 返回未匹配", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "篮球",
        teacher: "李四",
        department: "体育学院",
      },
    });
    const data = apiBody(response).data;
    expect(data.matched).toBe(false);
    expect(data.teacher).toBeNull();
    expect(data.course).toBeNull();
  });

  it("导入前详情返回可读错误", async () => {
    const { statusCode, body } = await teacherDetail("张三|数学学院");
    expect(statusCode).toBe(404);
    expect(body.error).toContain("未启用");
  });

  it("停用后搜索为空、解析未匹配", async () => {
    await importRich();
    await app.inject({
      method: "POST",
      url: "/api/ratings/toggle",
      payload: { enabled: false },
    });
    expect((await searchTeachers("吴永超")).total).toBe(0);
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/resolve",
      payload: {
        course_name: "篮球",
        teacher: "李四",
        department: "体育学院",
      },
    });
    expect(apiBody(response).data.matched).toBe(false);
  });
});

// ── 状态 ─────────────────────────────────────────────────────

describe("状态", () => {
  it("初始为空且未启用", async () => {
    const data = await status();
    expect(data.enabled).toBe(false);
    expect(data.data_present).toBe(false);
    expect(data.schema_version).toBeNull();
    expect(data.counts).toEqual({
      teachers: 0,
      courses: 0,
      evaluations: 0,
    });
    await expect(stat(base)).rejects.toBeDefined();
  });

  it("无数据时启用被拒绝", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/ratings/toggle",
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(400);
    expect(apiBody(response).success).toBe(false);
  });
});

// ── 导入 ─────────────────────────────────────────────────────

describe("导入", () => {
  it("成功导入持久化到项目外", async () => {
    const { statusCode, body } = await importBytes(validZip());
    expect(statusCode).toBe(200);
    const data = body.data;

    expect(data.enabled).toBe(true);
    expect(data.data_present).toBe(true);
    expect(data.schema_version).toBe(1);
    expect(data.generated_at).toBe("2026-12-16T07:08:34");
    expect(data.source).toBe("测试数据");
    expect(data.imported_at).not.toBeNull();
    expect(data.counts).toEqual({
      teachers: 2,
      courses: 1,
      evaluations: 2,
    });

    await expect(
      stat(join(base, "data", "manifest.json")),
    ).resolves.toBeDefined();
    await expect(stat(stateFile)).resolves.toBeDefined();
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    expect(state.enabled).toBe(true);
  });

  it("导入后状态一致", async () => {
    await importBytes(validZip());
    const data = await status();
    expect(data.enabled).toBe(true);
    expect(data.counts.teachers).toBe(2);
  });

  it("第二次导入替换数据且无残留", async () => {
    await importBytes(validZip("测试数据", "2026-01-01T00:00:00"));
    const second = await importBytes(
      validZip("测试数据", "2026-12-16T07:08:34"),
    );
    expect(second.statusCode).toBe(200);
    expect((await status()).generated_at).toBe("2026-12-16T07:08:34");
    const entries = await readdir(base);
    const leftovers = entries.filter(
      (name) =>
        name.startsWith(".import-") || name.startsWith(".backup-"),
    );
    expect(leftovers).toEqual([]);
  });

  it("导入压缩后大于 1 MB 的合法 zip", async () => {
    const content = bigZip();
    expect(content.byteLength).toBeGreaterThan(ONE_MB);

    const { statusCode, body } = await importBytes(content);
    expect(statusCode).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.counts).toEqual({
      teachers: 1,
      courses: 1,
      evaluations: BIG_EVALUATION_COUNT,
    });

    const data = await status();
    expect(data.enabled).toBe(true);
    expect(data.data_present).toBe(true);
    expect(data.counts.evaluations).toBe(BIG_EVALUATION_COUNT);
  });
});

// ── 导入拒绝 ─────────────────────────────────────────────────

describe("导入拒绝", () => {
  it("超过大小限制返回 413", async () => {
    settings.ratingsMaxZipMb = 1;
    const { statusCode } = await importBytes(
      new Uint8Array(1024 * 1024 + 1),
    );
    expect(statusCode).toBe(413);
    expect((await status()).data_present).toBe(false);
  });

  it("超过单请求限制的 zip 被截断并返回 413，不替换旧数据", async () => {
    await importBytes(validZip());
    settings.ratingsMaxZipMb = 1;

    const content = bigZip();
    expect(content.byteLength).toBeGreaterThan(ONE_MB);
    const { statusCode, body } = await importBytes(content);
    expect(statusCode).toBe(413);
    expect(body.success).toBe(false);
    expect(body.error).toContain("超过大小限制");

    const data = await status();
    expect(data.data_present).toBe(true);
    expect(data.counts).toEqual({
      teachers: 2,
      courses: 1,
      evaluations: 2,
    });
  });

  it("损坏 zip 返回 400", async () => {
    const { statusCode, body } = await importBytes(
      new TextEncoder().encode("not a zip file"),
    );
    expect(statusCode).toBe(400);
    expect(body.error).toContain("zip");
  });

  it("路径穿越条目被拒绝", async () => {
    const { manifest, files } = parts();
    const content = buildZip(manifest, files, {
      "../evil.json": "x",
    });
    const { statusCode } = await importBytes(content);
    expect(statusCode).toBe(400);
    await expect(stat(join(tempDir, "evil.json"))).rejects.toBeDefined();
    expect((await status()).data_present).toBe(false);
  });

  it("绝对路径条目被拒绝", async () => {
    const { manifest, files } = parts();
    const content = buildZip(manifest, files, {
      "/tmp/evil.json": "x",
    });
    const { statusCode } = await importBytes(content);
    expect(statusCode).toBe(400);
  });

  it("符号链接条目被拒绝", async () => {
    const { manifest, files } = parts();
    const content = makeZip({
      "manifest.json": JSON.stringify(manifest),
      "courses.jsonl": files["courses.jsonl"] as string,
      "evaluations.jsonl": files["evaluations.jsonl"] as string,
      "teachers.jsonl": [
        new Uint8Array(),
        { os: 3, attrs: 0o120777 << 16 },
      ],
    });
    const { statusCode, body } = await importBytes(content);
    expect(statusCode).toBe(400);
    expect(body.error).toContain("符号链接");
  });

  it("缺少文件被拒绝", async () => {
    const { manifest, files } = parts();
    const trimmed = { ...files };
    delete trimmed["courses.jsonl"];
    const content = buildZip(manifest, trimmed);
    const { statusCode, body } = await importBytes(content);
    expect(statusCode).toBe(400);
    expect(body.error).toContain("zip");
  });

  it("sha256 错误回滚旧数据", async () => {
    expect((await importBytes(validZip())).statusCode).toBe(200);
    const before = await status();
    const beforeTeachers = await readFile(
      join(base, "data", "teachers.jsonl"),
    );

    const { manifest, files } = parts(
      "测试数据",
      "2027-01-01T00:00:00",
    );
    const tampered = {
      ...files,
      "teachers.jsonl": `${files["teachers.jsonl"]}\n`,
    };
    const { statusCode, body } = await importBytes(
      buildZip(manifest, tampered),
    );
    expect(statusCode).toBe(400);
    expect(body.error).toContain("sha256");

    const after = await status();
    expect(after.counts).toEqual(before.counts);
    expect(after.generated_at).toBe(before.generated_at);
    expect(after.imported_at).toBe(before.imported_at);
    const afterTeachers = await readFile(
      join(base, "data", "teachers.jsonl"),
    );
    expect(afterTeachers.equals(beforeTeachers)).toBe(true);
  });

  it("不支持的 schema_version", async () => {
    const { manifest, files } = parts();
    const badManifest = { ...manifest, schema_version: 2 };
    const { statusCode, body } = await importBytes(
      buildZip(badManifest, files),
    );
    expect(statusCode).toBe(400);
    expect(body.error).toContain("schema_version");
  });
});

// ── 启停与删除 ───────────────────────────────────────────────

describe("启停与删除", () => {
  it("停用后重新启用", async () => {
    await importBytes(validZip());

    const off = await app.inject({
      method: "POST",
      url: "/api/ratings/toggle",
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(apiBody(off).data.enabled).toBe(false);
    expect(apiBody(off).data.data_present).toBe(true);

    const on = await app.inject({
      method: "POST",
      url: "/api/ratings/toggle",
      payload: { enabled: true },
    });
    expect(on.statusCode).toBe(200);
    expect(apiBody(on).data.enabled).toBe(true);
  });

  it("删除数据与状态，可重复并重新导入", async () => {
    await importBytes(validZip());
    const response = await app.inject({
      method: "DELETE",
      url: "/api/ratings/data",
    });
    expect(response.statusCode).toBe(200);
    const data = apiBody(response).data;

    expect(data.enabled).toBe(false);
    expect(data.data_present).toBe(false);
    expect(data.counts).toEqual({
      teachers: 0,
      courses: 0,
      evaluations: 0,
    });
    await expect(stat(join(base, "data"))).rejects.toBeDefined();
    await expect(stat(stateFile)).rejects.toBeDefined();

    const again = await app.inject({
      method: "DELETE",
      url: "/api/ratings/data",
    });
    expect(again.statusCode).toBe(200);

    expect((await importBytes(validZip())).statusCode).toBe(200);
  });
});

describe("允许文件白名单", () => {
  it("仅允许四个根文件", () => {
    expect([...ALLOWED_FILES].sort()).toEqual(
      [...APPROVED_FILES].sort(),
    );
  });
});
