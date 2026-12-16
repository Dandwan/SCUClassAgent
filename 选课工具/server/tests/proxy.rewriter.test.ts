import * as cheerio from "cheerio";
import { describe, expect, it } from "vitest";

import {
  isDomainAllowed,
  pythonQuote,
  rewriteHtml,
  rewriteUrl,
} from "../src/proxy/rewriter.js";

const PAGE = "http://zhjw.scu.edu.cn/student/index";

const FIXTURE = `<!DOCTYPE html>
<html>
<head>
  <style>
    .a { background: url('/static/bg.png') }
    .b { background: url(data:image/png;base64,AAAA) }
  </style>
</head>
<body>
  <a id="internal" href="/student/course">课程</a>
  <a id="external" href="https://evil.example.com/x">外部</a>
  <a id="anchor" href="#top">锚点</a>
  <a id="relative" href="detail?id=1">相对</a>
  <form id="form" action="/login"><input name="u"></form>
  <script id="script" src="http://zhjw.scu.edu.cn/js/app.js"></script>
  <img id="ua" src="https://ua.scu.edu.cn/logo.png">
  <img id="data" data-src="/img/a.png">
  <div id="styled" style="background:url(/static/foo.png)">x</div>
  <div id="dataStyled" style="background:url(data:image/png;base64,BBBB)">x</div>
</body>
</html>`;

describe("isDomainAllowed", () => {
  it("仅允许白名单域名与其子域", () => {
    expect(isDomainAllowed("http://zhjw.scu.edu.cn/x")).toBe(true);
    expect(isDomainAllowed("https://sub.zhjw.scu.edu.cn/x")).toBe(true);
    expect(isDomainAllowed("https://ua.scu.edu.cn/x")).toBe(true);
    expect(isDomainAllowed("https://evil.com/x")).toBe(false);
    expect(isDomainAllowed("not a url")).toBe(false);
  });
});

describe("pythonQuote", () => {
  it("与 Python quote(safe='') 对 !'()* 的编码一致", () => {
    expect(pythonQuote("a b!'()*")).toBe("a%20b%21%27%28%29%2A");
  });
});

describe("rewriteUrl", () => {
  it("query 模式编码绝对 URL", () => {
    const rewritten = rewriteUrl("/student/course", PAGE);
    expect(rewritten).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/student/course"),
    );
  });

  it("path 模式保留 path + query + fragment", () => {
    expect(
      rewriteUrl("/student/course?a=1#top", PAGE, { usePath: true }),
    ).toBe("/student/course?a=1#top");
  });

  it("不改写 data:/锚点/外部域名", () => {
    expect(rewriteUrl("data:text/plain,x", PAGE)).toBeNull();
    expect(rewriteUrl("#top", PAGE)).toBeNull();
    expect(rewriteUrl("https://evil.com/x", PAGE)).toBeNull();
  });
});

describe("rewriteHtml", () => {
  it("重写白名单内的 href/src/action/data-src 与内联 CSS", () => {
    const html = rewriteHtml(FIXTURE, PAGE);
    const $ = cheerio.load(html);

    expect($("#internal").attr("href")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/student/course"),
    );
    expect($("#external").attr("href")).toBe("https://evil.example.com/x");
    expect($("#anchor").attr("href")).toBe("#top");
    expect($("#relative").attr("href")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/student/detail?id=1"),
    );
    expect($("#form").attr("action")).toBe(
      "/api/proxy/content?url=" + pythonQuote("http://zhjw.scu.edu.cn/login"),
    );
    expect($("#script").attr("src")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/js/app.js"),
    );
    expect($("#ua").attr("src")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("https://ua.scu.edu.cn/logo.png"),
    );
    expect($("#data").attr("data-src")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/img/a.png"),
    );

    const styleText = $("style").text();
    expect(styleText).toContain(
      `url("/api/proxy/content?url=${pythonQuote("http://zhjw.scu.edu.cn/static/bg.png")}")`,
    );
    expect(styleText).toContain("url(data:image/png;base64,AAAA)");

    expect($("#styled").attr("style")).toContain(
      `url("/api/proxy/content?url=${pythonQuote("http://zhjw.scu.edu.cn/static/foo.png")}")`,
    );
    expect($("#dataStyled").attr("style")).toContain(
      "url(data:image/png;base64,BBBB)",
    );
  });

  it("支持按属性覆盖前缀（browse 模式）", () => {
    const html = rewriteHtml(FIXTURE, PAGE, {
      attrPrefixes: {
        href: "/api/proxy/browse?url=",
        action: "/api/proxy/browse?url=",
      },
    });
    const $ = cheerio.load(html);
    expect($("#internal").attr("href")).toBe(
      "/api/proxy/browse?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/student/course"),
    );
    expect($("#script").attr("src")).toBe(
      "/api/proxy/content?url=" +
        pythonQuote("http://zhjw.scu.edu.cn/js/app.js"),
    );
  });

  it("path 模式（透明代理）只保留路径", () => {
    const html = rewriteHtml(FIXTURE, PAGE, {
      defaultPrefix: "/",
      usePath: true,
    });
    const $ = cheerio.load(html);
    expect($("#internal").attr("href")).toBe("/student/course");
    expect($("#ua").attr("src")).toBe("/logo.png");
    expect($("#form").attr("action")).toBe("/login");
  });
});
