import { describe, expect, it } from "vitest";

import {
  clientHash,
  md5Hex,
  sha256Hex,
} from "../src/lib/hash.js";

describe("哈希帮助函数", () => {
  it("sha256 已知向量", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("md5 已知向量", () => {
    expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
  });

  it("支持 Buffer 与 Uint8Array，且与字符串 UTF-8 一致", () => {
    const expected = sha256Hex("中文");
    expect(sha256Hex(Buffer.from("中文", "utf8"))).toBe(expected);
    expect(sha256Hex(new Uint8Array(Buffer.from("中文", "utf8")))).toBe(
      expected,
    );
  });

  it("clientHash 取 sha256 前 32 位", () => {
    const value = "client-123";
    expect(clientHash(value)).toBe(sha256Hex(value).slice(0, 32));
    expect(clientHash(value)).toHaveLength(32);
  });
});
