import { TextDecoder } from "node:util";

import { describe, expect, it } from "vitest";

import {
  charsetFromContentType,
  decodeBuffer,
} from "../src/lib/text.js";

let supportsGb18030 = true;
try {
  new TextDecoder("gb18030").decode(new Uint8Array([0]));
} catch {
  supportsGb18030 = false;
}

const GB18030_ZHONGWEN = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]);

describe("字符集解码", () => {
  it("从 Content-Type 提取 charset 并归一化 GBK", () => {
    expect(charsetFromContentType("text/html; charset=GBK")).toBe(
      "gb18030",
    );
    expect(
      charsetFromContentType('text/html; charset="utf-8"'),
    ).toBe("utf-8");
    expect(charsetFromContentType("application/json")).toBeNull();
    expect(charsetFromContentType(null)).toBeNull();
  });

  it("按显式 charset 解码", () => {
    expect(
      decodeBuffer(
        Buffer.from("中文", "utf8"),
        "text/html; charset=utf-8",
      ),
    ).toBe("中文");
  });

  it("未声明 charset 时 UTF-8 优先", () => {
    expect(decodeBuffer(Buffer.from("课程", "utf8"))).toBe("课程");
  });

  it.skipIf(!supportsGb18030)(
    "非法 UTF-8 回退 GB18030",
    () => {
      expect(decodeBuffer(GB18030_ZHONGWEN)).toBe("中文");
      expect(
        decodeBuffer(GB18030_ZHONGWEN, "text/html; charset=gbk"),
      ).toBe("中文");
    },
  );
});
