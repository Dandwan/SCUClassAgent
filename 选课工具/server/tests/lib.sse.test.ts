import { describe, expect, it } from "vitest";

import {
  encodeSseComment,
  encodeSseEvent,
  parseSseText,
  SseParser,
} from "../src/lib/sse.js";

describe("SSE 编码", () => {
  it("编码事件名与 JSON 数据，保留非 ASCII", () => {
    expect(encodeSseEvent("start", { message: "你好", n: 1 })).toBe(
      'event: start\ndata: {"message":"你好","n":1}\n\n',
    );
  });

  it("字符串数据原样输出，BigInt 转为字符串", () => {
    expect(encodeSseEvent("raw", "hello")).toBe(
      "event: raw\ndata: hello\n\n",
    );
    expect(encodeSseEvent("big", { value: 10n })).toBe(
      'event: big\ndata: {"value":"10"}\n\n',
    );
  });

  it("编码心跳注释", () => {
    expect(encodeSseComment()).toBe(": keep-alive\n\n");
  });
});

describe("SSE 解析", () => {
  it("解析单个事件", () => {
    expect(parseSseText('event: delta\ndata: {"text":"hi"}\n\n')).toEqual([
      { event: "delta", data: '{"text":"hi"}' },
    ]);
  });

  it("解析多个事件与多行 data", () => {
    const events = parseSseText(
      "event: a\ndata: line1\ndata: line2\n\nevent: b\ndata: x\n\n",
    );
    expect(events).toEqual([
      { event: "a", data: "line1\nline2" },
      { event: "b", data: "x" },
    ]);
  });

  it("支持 CRLF 与注释行", () => {
    const events = parseSseText(
      ": ping\r\nevent: done\r\ndata: {}\r\n\r\n",
    );
    expect(events).toEqual([{ event: "done", data: "{}" }]);
  });

  it("支持 id 与 retry 字段", () => {
    const events = parseSseText(
      "id: 7\nretry: 1000\nevent: x\ndata: y\n\n",
    );
    expect(events).toEqual([
      { event: "x", data: "y", id: "7", retry: 1000 },
    ]);
  });

  it("跨 chunk 增量解析", () => {
    const parser = new SseParser();
    expect(parser.feed("event: del")).toEqual([]);
    expect(parser.feed('ta\ndata: {"text":')).toEqual([]);
    expect(parser.feed('"hi"}\n')).toEqual([]);
    expect(parser.feed("\n")).toEqual([
      { event: "delta", data: '{"text":"hi"}' },
    ]);
  });

  it("跨 chunk 的 CRLF 不会被拆成两个换行", () => {
    const parser = new SseParser();
    expect(parser.feed("event: x\r")).toEqual([]);
    expect(parser.feed("\ndata: y\r")).toEqual([]);
    expect(parser.feed("\n\r\n")).toEqual([{ event: "x", data: "y" }]);
  });

  it("flush 容忍末尾缺少空行", () => {
    const parser = new SseParser();
    expect(parser.feed("event: end\ndata: {}")).toEqual([]);
    expect(parser.flush()).toEqual([{ event: "end", data: "{}" }]);
  });

  it("没有 data 与 event 的空行不产生事件", () => {
    expect(parseSseText("\n\n: comment\n\n")).toEqual([]);
  });
});
