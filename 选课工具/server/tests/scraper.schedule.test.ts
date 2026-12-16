import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { HttpResponse } from "../src/lib/http.js";
import {
  fetchUserSchedule,
  parseScheduleItemFromApi,
  parseScheduleResponse,
  resetScheduleCache,
} from "../src/scraper/schedule.js";
import type { ScraperClient } from "../src/scraper/courses.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "scraper");

afterEach(() => {
  resetScheduleCache();
});

async function loadFixture(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(FIXTURES, name), "utf8"));
}

function jsonResponse(value: unknown, statusCode = 200): HttpResponse {
  return {
    statusCode,
    headers: { "content-type": "application/json;charset=utf-8" },
    body: Buffer.from(JSON.stringify(value), "utf8"),
    url: "http://zhjw.scu.edu.cn/mock",
    setCookie: [],
  };
}

function makeClient(
  handler: () => Promise<HttpResponse>,
  counter?: { calls: number },
): ScraperClient {
  return {
    fetch: async () => {
      if (counter) {
        counter.calls += 1;
      }
      return handler();
    },
  };
}

describe("parseScheduleResponse", () => {
  it("逐字段解析课表课程与兜底教学时间", async () => {
    const fixture = await loadFixture("schedule.json");
    const courses = parseScheduleResponse(fixture);
    expect(courses).toHaveLength(2);

    expect(courses[0]).toMatchObject({
      course_code: "304065010",
      seq_code: "01",
      name: "数据结构",
      teachers: ["张三", "李四"],
      credit: 3.5,
      course_property: "必修",
      course_category: "专业核心课",
      status: "置入",
      campus: "江安",
      classroom: "江安一教A101 江安一教A101",
      week_desc: "1-16周",
    });
    expect(courses[0]!.time_slots).toEqual([
      { weekday: 1, start_period: 3, duration: 2 },
      { weekday: 3, start_period: 5, duration: 2 },
    ]);

    expect(courses[1]).toMatchObject({
      course_code: "304065011",
      seq_code: "02",
      name: "操作系统",
      teachers: ["王五"],
      credit: 2,
      course_property: "选修",
      course_category: "专业选修课",
      status: "选课",
      campus: "",
      classroom: "",
      week_desc: "",
    });
    expect(courses[1]!.time_slots).toEqual([
      { weekday: 1, start_period: 9, duration: 2 },
    ]);
  });

  it("单条无效数据跳过，不中断整体", () => {
    const courses = parseScheduleResponse({
      dateList: [
        {
          selectCourseList: [
            { id: {}, courseName: "" },
            {
              id: { coureNumber: "C1" },
              courseName: "有效课程",
              timeAndPlaceList: [],
            },
          ],
        },
      ],
    });
    expect(courses).toHaveLength(1);
    expect(courses[0]!.course_code).toBe("C1");
  });

  it("越界节次导致单条解析失败", () => {
    expect(
      parseScheduleItemFromApi({
        id: { coureNumber: "C1" },
        courseName: "越界",
        timeAndPlaceList: [
          { classDay: "8", classSessions: "1", continuingSession: "1" },
        ],
      }),
    ).toBeNull();
  });
});

describe("fetchUserSchedule", () => {
  it("解析课表并做进程内缓存", async () => {
    const fixture = await loadFixture("schedule.json");
    const counter = { calls: 0 };
    const client = makeClient(async () => jsonResponse(fixture), counter);

    const first = await fetchUserSchedule(client, {
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(first).toHaveLength(2);
    expect(counter.calls).toBe(1);

    const second = await fetchUserSchedule(client, {
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(second).toHaveLength(2);
    expect(counter.calls).toBe(1);

    await fetchUserSchedule(client, {
      forceRefresh: true,
      baseUrl: "http://zhjw.scu.edu.cn",
    });
    expect(counter.calls).toBe(2);
  });

  it("上游失败或非法 JSON 抛出 502 语义错误", async () => {
    const failing = makeClient(async () => jsonResponse({}, 500));
    await expect(
      fetchUserSchedule(failing, { baseUrl: "http://zhjw.scu.edu.cn" }),
    ).rejects.toMatchObject({ statusCode: 502 });

    const invalid = makeClient(async () => ({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from("not-json", "utf8"),
      url: "http://zhjw.scu.edu.cn/mock",
      setCookie: [],
    }));
    await expect(
      fetchUserSchedule(invalid, { baseUrl: "http://zhjw.scu.edu.cn" }),
    ).rejects.toMatchObject({ statusCode: 502 });
  });
});
