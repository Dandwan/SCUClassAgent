/**
 * SSE 编码与增量解析。
 *
 * 编码格式与 Python `routers/ai.py` 的 `_sse()` 一致：
 * `event: <name>\n` + `data: <json>\n\n`，JSON 保留非 ASCII 字符。
 * 解析器支持跨 chunk 的增量输入、CRLF/CR/LF 换行、多行 data 与注释。
 */

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

function replacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

/** 把事件与数据编码为 SSE 文本块。 */
export function encodeSseEvent(event: string, data: unknown): string {
  const payload =
    typeof data === "string" ? data : JSON.stringify(data, replacer);
  return `event: ${event}\ndata: ${payload}\n\n`;
}

/** 编码注释行（心跳）。 */
export function encodeSseComment(comment = "keep-alive"): string {
  return `: ${comment}\n\n`;
}

export class SseParser {
  private buffer = "";
  private eventName = "";
  private dataLines: string[] = [];
  private lastEventId: string | undefined;
  private retry: number | undefined;

  /** 输入一段 chunk，返回其中已经完整的事件。 */
  feed(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];
    while (true) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match || match.index === undefined) {
        break;
      }
      // 行尾的孤立 \r 可能是下一段 \r\n 的前半，等待更多数据。
      if (
        match[0] === "\r" &&
        match.index === this.buffer.length - 1
      ) {
        break;
      }
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      this.handleLine(line, events);
    }
    return events;
  }

  /** 流结束时冲刷剩余内容（容忍末尾缺少空行）。 */
  flush(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      const line = this.buffer;
      this.buffer = "";
      this.handleLine(line, events);
    }
    this.dispatch(events);
    return events;
  }

  private handleLine(line: string, events: SseEvent[]): void {
    if (line === "") {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    switch (field) {
      case "event":
        this.eventName = value;
        break;
      case "data":
        this.dataLines.push(value);
        break;
      case "id":
        if (!value.includes("\0")) {
          this.lastEventId = value;
        }
        break;
      case "retry": {
        if (/^\d+$/.test(value)) {
          this.retry = Number(value);
        }
        break;
      }
      default:
        // 未知字段按 SSE 规范忽略。
        break;
    }
  }

  private dispatch(events: SseEvent[]): void {
    if (this.eventName === "" && this.dataLines.length === 0) {
      return;
    }
    const event: SseEvent = {
      event: this.eventName || "message",
      data: this.dataLines.join("\n"),
    };
    if (this.lastEventId !== undefined) {
      event.id = this.lastEventId;
    }
    if (this.retry !== undefined) {
      event.retry = this.retry;
    }
    events.push(event);
    this.eventName = "";
    this.dataLines = [];
  }
}

/** 一次性解析整段 SSE 文本。 */
export function parseSseText(text: string): SseEvent[] {
  const parser = new SseParser();
  return [...parser.feed(text), ...parser.flush()];
}
