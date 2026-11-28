import { describe, it, expect } from "vitest";
import { mergeOlder, needsInterrupt, toMessages } from "./transcript.ts";

describe("user attachments", () => {
  it("keeps only the file names of a user message", () => {
    const [message] = toMessages([
      { type: "user", text: "看", id: "msg_1", files: [{ name: "a.md", data: "aGk=", mime: "text/plain" }] },
    ]);
    expect(message).toEqual({ role: "user", text: "看", id: "msg_1", files: [{ name: "a.md" }] });
  });
});

describe("toMessages", () => {
  it("maps user text and the assistant's text parts into bubbles", () => {
    const raw = [
      { type: "user", text: "你好" },
      { type: "assistant", content: [{ type: "text", text: "你" }, { type: "text", text: "好" }] },
      { type: "idle", outcome: "succeeded" },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "你好" },
      {
        role: "agent",
        reply: {
          parts: [
            { kind: "text", key: "0", text: "你" },
            { kind: "text", key: "1", text: "好" },
          ],
          status: "succeeded",
          forms: [],
        },
      },
    ]);
  });

  it.each(["failed", "interrupted"])("applies the idle outcome %s to the last reply", (outcome) => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "text", text: "x" }] },
      { type: "idle", outcome },
    ];
    expect(toMessages(raw).at(-1)).toEqual({
      role: "agent",
      reply: { parts: [{ kind: "text", key: "0", text: "x" }], status: outcome, forms: [] },
    });
  });

  it("keeps reasoning and tool parts with their status, output and diff", () => {
    const raw = [
      { type: "user", text: "hi" },
      {
        type: "assistant",
        content: [
          { type: "reasoning", text: "想想" },
          {
            type: "tool",
            id: "call_1",
            name: "edit",
            state: {
              status: "completed",
              content: [{ type: "text", text: "Edited a.txt" }],
              metadata: { files: [{ file: "a.txt", patch: "-a\n+b\n" }] },
            },
          },
        ],
      },
      { type: "idle", outcome: "succeeded" },
    ];
    expect(toMessages(raw).at(-1)).toEqual({
      role: "agent",
      reply: {
        parts: [
          { kind: "reasoning", key: "0", text: "想想" },
          { kind: "tool", id: "call_1", name: "edit", status: "done", output: "Edited a.txt", patches: ["-a\n+b\n"] },
        ],
        status: "succeeded",
        forms: [],
      },
    });
  });

  it("marks a failed tool from its state", () => {
    const raw = [
      { type: "user", text: "hi" },
      {
        type: "assistant",
        content: [{ type: "tool", id: "call_1", name: "write", state: { status: "failed", error: { message: "bad" } } }],
      },
      { type: "idle", outcome: "failed" },
    ];
    expect(toMessages(raw).at(-1)).toEqual({
      role: "agent",
      reply: {
        parts: [{ kind: "tool", id: "call_1", name: "write", status: "failed", output: "", patches: [], error: "bad" }],
        status: "failed",
        forms: [],
      },
    });
  });

  it("reads a subagent's agent and description from the task input", () => {
    const raw = [
      { type: "user", text: "审查" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            id: "call_1",
            name: "subagent",
            state: {
              status: "completed",
              input: { description: "Standards review", agent: "general" },
              content: [{ type: "text", text: "The subagent is working in the background" }],
              metadata: { sessionID: "ses_child" },
            },
          },
        ],
      },
      { type: "idle", outcome: "succeeded" },
    ];
    expect(toMessages(raw).at(-1)).toEqual({
      role: "agent",
      reply: {
        parts: [
          {
            kind: "tool",
            id: "call_1",
            name: "subagent",
            status: "done",
            output: "The subagent is working in the background",
            patches: [],
            agent: "general",
            description: "Standards review",
            subagentSessionID: "ses_child",
          },
        ],
        status: "succeeded",
        forms: [],
      },
    });
  });

  it("keeps the Run's end marker when a later Run follows", () => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "reasoning", text: "想" }] },
      { type: "idle", outcome: "succeeded" },
      { type: "system", text: "模型切换" },
      { type: "user", text: "继续" },
      { type: "assistant", content: [{ type: "text", text: "好" }] },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      { role: "agent", reply: { parts: [{ kind: "reasoning", key: "0", text: "想" }], status: "succeeded", forms: [] } },
      { role: "user", text: "继续" },
      { role: "agent", reply: { parts: [{ kind: "text", key: "0", text: "好" }], status: "streaming", forms: [] } },
    ]);
  });

  it("keeps an idle that arrives without assistant text so a finished Run is not mistaken for streaming", () => {
    const raw = [{ type: "user", text: "hi" }, { type: "idle", outcome: "interrupted" }];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      { role: "agent", reply: { parts: [], status: "interrupted", forms: [] } },
    ]);
    expect(needsInterrupt(toMessages(raw))).toBe(false);
  });

  it("leaves a reply without an idle in the streaming state", () => {
    expect(
      toMessages([
        { type: "user", text: "hi" },
        { type: "assistant", content: [{ type: "text", text: "半" }] },
      ]).at(-1),
    ).toEqual({ role: "agent", reply: { parts: [{ kind: "text", key: "0", text: "半" }], status: "streaming", forms: [] } });
  });

  it("accepts the API's newest-first page and returns oldest-first messages", () => {
    const newestFirst = [
      { type: "idle", outcome: "succeeded" },
      { type: "assistant", content: [{ type: "text", text: "后" }] },
      { type: "user", text: "先" },
    ];
    expect(toMessages(newestFirst, true)).toEqual([
      { role: "user", text: "先" },
      { role: "agent", reply: { parts: [{ kind: "text", key: "0", text: "后" }], status: "succeeded", forms: [] } },
    ]);
  });

  it("joins every assistant message of one Run into a single reply", () => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "text", text: "一" }, { type: "tool", id: "c", name: "read" }] },
      { type: "assistant", content: [{ type: "text", text: "二" }] },
      { type: "idle", outcome: "failed" },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      {
        role: "agent",
        reply: {
          parts: [
            { kind: "text", key: "0", text: "一" },
            { kind: "tool", id: "c", name: "read", status: "running", output: "", patches: [], error: undefined },
            { kind: "text", key: "0", text: "二" },
          ],
          status: "failed",
          forms: [],
        },
      },
    ]);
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
      { role: "agent", reply: { parts: [{ kind: "text", key: "0", text: "x" }], status: "interrupted", forms: [] } },
    ]);
  });
});

describe("needsInterrupt", () => {
  it("is true for a streaming reply or a trailing user message", () => {
    expect(needsInterrupt([{ role: "agent", reply: { parts: [], status: "streaming", forms: [] } }])).toBe(true);
    expect(needsInterrupt([{ role: "user", text: "hi" }])).toBe(true);
  });

  it("is false for a finished reply or an empty transcript", () => {
    expect(needsInterrupt([{ role: "agent", reply: { parts: [], status: "succeeded", forms: [] } }])).toBe(false);
    expect(needsInterrupt([])).toBe(false);
  });
});
