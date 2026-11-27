import { describe, it, expect } from "vitest";
import { parseSse } from "./sse.ts";

describe("parseSse", () => {
  it("returns complete data frames and keeps the trailing partial frame", () => {
    const first = parseSse('data: {"type":"a"}\n\ndata: {"ty');
    expect(first).toEqual({ events: [{ type: "a" }], rest: 'data: {"ty' });

    const second = parseSse(first.rest + 'pe":"b"}\n\n');
    expect(second).toEqual({ events: [{ type: "b" }], rest: "" });
  });

  it("ignores heartbeat comments", () => {
    expect(parseSse(": ping\n\n")).toEqual({ events: [], rest: "" });
  });
});
