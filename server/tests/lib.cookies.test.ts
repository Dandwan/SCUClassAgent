import { describe, expect, it } from "vitest";

import {
  CookieJar,
  cookieDomainMatches,
  cookiePathMatches,
  defaultCookiePath,
  parseSetCookie,
} from "../src/lib/cookies.js";

const JW = "http://zhjw.scu.edu.cn";
const NOW = 1_700_000_000_000; // 2023-11-14T22:13:20Z

describe("parseSetCookie", () => {
  it("解析 name/value 与全部属性", () => {
    const cookie = parseSetCookie(
      "JSESSIONID=abc123; Path=/student; Domain=.zhjw.scu.edu.cn; " +
        "Expires=Wed, 21 Oct 2037 07:28:00 GMT; Secure; HttpOnly",
      `${JW}/student/index`,
      NOW,
    );
    expect(cookie).not.toBeNull();
    expect(cookie).toMatchObject({
      name: "JSESSIONID",
      value: "abc123",
      domain: "zhjw.scu.edu.cn",
      hostOnly: false,
      path: "/student",
      secure: true,
      httpOnly: true,
    });
    expect(cookie?.expires).toBe(Date.parse("2037-10-21T07:28:00Z") / 1000);
  });

  it("Max-Age 优先于 Expires", () => {
    const cookie = parseSetCookie(
      "a=1; Max-Age=60; Expires=Wed, 21 Oct 2015 07:28:00 GMT",
      `${JW}/x`,
      NOW,
    );
    expect(cookie?.expires).toBe(NOW / 1000 + 60);
  });

  it("无 Domain 属性时视为 host-only，默认 path 取上级目录", () => {
    const cookie = parseSetCookie("a=1", `${JW}/student/course/index`, NOW);
    expect(cookie).toMatchObject({
      domain: "zhjw.scu.edu.cn",
      hostOnly: true,
      path: "/student/course",
    });
  });

  it("非法 Set-Cookie 返回 null", () => {
    expect(parseSetCookie("", `${JW}/`, NOW)).toBeNull();
    expect(parseSetCookie("novalue", `${JW}/`, NOW)).toBeNull();
  });
});

describe("domain/path 匹配", () => {
  it("域 cookie 匹配自身与子域", () => {
    const cookie = { domain: "zhjw.scu.edu.cn", hostOnly: false };
    expect(cookieDomainMatches("zhjw.scu.edu.cn", cookie)).toBe(true);
    expect(cookieDomainMatches("sub.zhjw.scu.edu.cn", cookie)).toBe(true);
    expect(cookieDomainMatches("evil.com", cookie)).toBe(false);
  });

  it("host-only cookie 只匹配自身", () => {
    const cookie = { domain: "zhjw.scu.edu.cn", hostOnly: true };
    expect(cookieDomainMatches("zhjw.scu.edu.cn", cookie)).toBe(true);
    expect(cookieDomainMatches("sub.zhjw.scu.edu.cn", cookie)).toBe(false);
  });

  it("空 domain 匹配任意主机", () => {
    expect(cookieDomainMatches("anything.test", { domain: "", hostOnly: false })).toBe(
      true,
    );
  });

  it("路径按边界匹配", () => {
    expect(cookiePathMatches("/student/index", "/student")).toBe(true);
    expect(cookiePathMatches("/student/index", "/")).toBe(true);
    expect(cookiePathMatches("/studentx", "/student")).toBe(false);
    expect(cookiePathMatches("/student", "/student/")).toBe(false);
  });

  it("默认 path", () => {
    expect(defaultCookiePath("http://a/b/c")).toBe("/b");
    expect(defaultCookiePath("http://a/")).toBe("/");
    expect(defaultCookiePath("http://a")).toBe("/");
  });
});

describe("CookieJar", () => {
  it("按域名/路径组装 Cookie 头", () => {
    const jar = new CookieJar();
    jar.setCookie("A=1; Domain=.scu.edu.cn; Path=/", `${JW}/`, NOW);
    jar.setCookie("B=2; Path=/student", `${JW}/student/x`, NOW);
    jar.setCookie("C=3; Path=/other", `${JW}/other`, NOW);
    jar.setCookie("D=4; Domain=.ua.scu.edu.cn; Path=/", `${JW}/`, NOW);

    const header = jar.getCookieHeader(`${JW}/student/index`);
    expect(header).toContain("A=1");
    expect(header).toContain("B=2");
    expect(header).not.toContain("C=3");
    expect(header).not.toContain("D=4");
  });

  it("同名同域同路径覆盖旧值", () => {
    const jar = new CookieJar();
    jar.setCookie("A=1; Path=/", `${JW}/`, NOW);
    jar.setCookie("A=2; Path=/", `${JW}/`, NOW);
    expect(jar.size).toBe(1);
    expect(jar.getCookieHeader(`${JW}/`)).toBe("A=2");
  });

  it("Max-Age=0 删除已有 cookie", () => {
    const jar = new CookieJar();
    jar.setCookie("A=1; Path=/", `${JW}/`, NOW);
    jar.setCookie("A=; Max-Age=0; Path=/", `${JW}/`, NOW);
    expect(jar.size).toBe(0);
  });

  it("过期后不再回传", () => {
    const jar = new CookieJar();
    jar.setCookie("A=1; Max-Age=10; Path=/", `${JW}/`, NOW);
    expect(jar.getCookieHeader(`${JW}/`, NOW + 9_000)).toBe("A=1");
    expect(jar.getCookieHeader(`${JW}/`, NOW + 11_000)).toBe("");
  });

  it("Secure cookie 只回传给 https", () => {
    const jar = new CookieJar();
    jar.setCookie("S=1; Secure; Path=/", `${JW}/`, NOW);
    expect(jar.getCookieHeader("http://zhjw.scu.edu.cn/")).toBe("");
    expect(jar.getCookieHeader("https://zhjw.scu.edu.cn/")).toBe("S=1");
  });

  it("JSON 往返保持字段", () => {
    const jar = new CookieJar();
    jar.setCookie(
      "JSESSIONID=abc; Domain=.zhjw.scu.edu.cn; Path=/; HttpOnly",
      `${JW}/`,
      NOW,
    );
    const restored = CookieJar.fromJSON(JSON.parse(JSON.stringify(jar.toJSON())));
    expect(restored.toJSON()).toEqual(jar.toJSON());
    expect(restored.getCookieHeader(`${JW}/student`)).toBe("JSESSIONID=abc");
  });

  it("非法 JSON 数据被忽略", () => {
    expect(CookieJar.fromJSON(null).size).toBe(0);
    expect(CookieJar.fromJSON([{ value: "x" }]).size).toBe(0);
  });
});
