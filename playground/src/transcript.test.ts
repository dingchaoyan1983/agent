import { describe, it, expect } from "vitest";
import { mergeOlder, needsInterrupt, toMessages } from "./transcript.ts";

describe("toMessages", () => {
  it("maps user text and the assistant's text parts into bubbles", () => {
    const raw = [
      { type: "user", text: "你好" },
      { type: "assistant", content: [{ type: "text", text: "你" }, { type: "text", text: "好" }] },
      { type: "idle", outcome: "succeeded" },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "你好" },
      { role: "agent", reply: { text: "你好", status: "succeeded", forms: [] } },
    ]);
  });

  it.each(["failed", "interrupted"])("applies the idle outcome %s to the last reply", (outcome) => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "text", text: "x" }] },
      { type: "idle", outcome },
    ];
    expect(toMessages(raw).at(-1)).toEqual({ role: "agent", reply: { text: "x", status: outcome, forms: [] } });
  });

  it("ignores tool and reasoning parts but keeps the Run's end marker", () => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "tool", name: "question" }, { type: "reasoning", text: "想" }] },
      { type: "idle", outcome: "succeeded" },
      { type: "system", text: "模型切换" },
      { type: "user", text: "再来" },
      { type: "assistant", content: [{ type: "text", text: "好" }] },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      { role: "agent", reply: { text: "", status: "succeeded", forms: [] } },
      { role: "user", text: "再来" },
      { role: "agent", reply: { text: "好", status: "streaming", forms: [] } },
    ]);
  });

  it("keeps an idle that arrives without assistant text so a finished Run is not mistaken for streaming", () => {
    const raw = [{ type: "user", text: "hi" }, { type: "idle", outcome: "interrupted" }];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      { role: "agent", reply: { text: "", status: "interrupted", forms: [] } },
    ]);
    expect(needsInterrupt(toMessages(raw))).toBe(false);
  });

  it("leaves a reply without an idle in the streaming state", () => {
    expect(
      toMessages([
        { type: "user", text: "hi" },
        { type: "assistant", content: [{ type: "text", text: "半" }] },
      ]).at(-1),
    ).toEqual({ role: "agent", reply: { text: "半", status: "streaming", forms: [] } });
  });

  it("accepts the API's newest-first page and returns oldest-first messages", () => {
    const newestFirst = [
      { type: "idle", outcome: "succeeded" },
      { type: "assistant", content: [{ type: "text", text: "你好" }] },
      { type: "user", text: "你好" },
    ];
    expect(toMessages(newestFirst, true)).toEqual([
      { role: "user", text: "你好" },
      { role: "agent", reply: { text: "你好", status: "succeeded", forms: [] } },
    ]);
  });

  it("joins every assistant message of one Run into a single reply", () => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "text", text: "一" }, { type: "tool" }] },
      { type: "assistant", content: [{ type: "text", text: "二" }] },
      { type: "idle", outcome: "failed" },
    ];
    expect(toMessages(raw)).toEqual([{ role: "user", text: "hi" }, { role: "agent", reply: { text: "一二", status: "failed", forms: [] } }]);
  });
});

describe("mergeOlder", () => {
  it("keeps an older page's Run end marker attached to its reply", () => {
    const newestFirst = [
      { type: "idle", outcome: "interrupted" },
      { type: "assistant", content: [{ type: "text", text: "x" }] },
    ];
    const older = [{ type: "user", text: "hi" }];
    const merged = mergeOlder(newestFirst, older);
    expect(merged).toEqual([...newestFirst, ...older]);
    expect(toMessages(merged, true)).toEqual([
      { role: "user", text: "hi" },
      { role: "agent", reply: { text: "x", status: "interrupted", forms: [] } },
    ]);
  });
});

describe("needsInterrupt", () => {
  it("is true for a streaming reply or a trailing user message", () => {
    expect(needsInterrupt([{ role: "agent", reply: { text: "a", status: "streaming", forms: [] } }])).toBe(true);
    expect(needsInterrupt([{ role: "user", text: "hi" }])).toBe(true);
  });

  it("is false for a finished reply or an empty transcript", () => {
    expect(needsInterrupt([{ role: "agent", reply: { text: "a", status: "succeeded", forms: [] } }])).toBe(false);
    expect(needsInterrupt([])).toBe(false);
  });
});
