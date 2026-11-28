import { describe, it, expect } from "vitest";
import { applyEvent, finishReply, latestSubagentIds, toBlocks, updateLastAgent, type Message, type Reply } from "./reply.ts";

const streaming: Reply = { parts: [], status: "streaming", forms: [] };
const delta = (type: string, ordinal: number, text: string) => ({
  type,
  data: { assistantMessageID: "msg_1", ordinal, delta: text },
});

describe("applyEvent", () => {
  it("appends text deltas while streaming", () => {
    const once = applyEvent(streaming, delta("session.text.delta", 0, "你"));
    const twice = applyEvent(once, delta("session.text.delta", 0, "好"));
    expect(twice).toEqual({ parts: [{ kind: "text", key: "msg_1:0", text: "你好" }], status: "streaming", forms: [] });
  });

  it("keeps reasoning and text in separate parts, in arrival order", () => {
    let reply = applyEvent(streaming, delta("session.reasoning.delta", 0, "想一下"));
    reply = applyEvent(reply, delta("session.text.delta", 1, "好的"));
    expect(reply.parts).toEqual([
      { kind: "reasoning", key: "msg_1:0", text: "想一下" },
      { kind: "text", key: "msg_1:1", text: "好的" },
    ]);
  });

  it("adds a running tool on input start and completes it on success", () => {
    let reply = applyEvent(streaming, { type: "session.tool.input.started", data: { id: "call_1", name: "edit" } });
    expect(reply.parts).toEqual([{ kind: "tool", id: "call_1", name: "edit", status: "running", patches: [] }]);
    reply = applyEvent(reply, {
      type: "session.tool.success",
      data: {
        id: "call_1",
        content: [{ type: "text", text: "Edited a.txt" }],
        metadata: { files: [{ file: "a.txt", patch: "-hello\n+bye\n" }] },
      },
    });
    expect(reply.parts).toEqual([
      { kind: "tool", id: "call_1", name: "edit", status: "done", output: "Edited a.txt", patches: ["-hello\n+bye\n"] },
    ]);
  });

  it("labels a subagent tool from the called event", () => {
    let reply = applyEvent(streaming, { type: "session.tool.input.started", data: { id: "call_1", name: "subagent" } });
    reply = applyEvent(reply, {
      type: "session.tool.called",
      data: { id: "call_1", input: { description: "Standards review", agent: "general", sessionID: "ses_child" } },
    });
    expect(reply.parts).toEqual([
      {
        kind: "tool",
        id: "call_1",
        name: "subagent",
        status: "running",
        patches: [],
        agent: "general",
        description: "Standards review",
        subagentSessionID: "ses_child",
      },
    ]);
  });

  it("marks a tool failed with its error message", () => {
    let reply = applyEvent(streaming, { type: "session.tool.input.started", data: { id: "call_1", name: "write" } });
    reply = applyEvent(reply, { type: "session.tool.failed", data: { id: "call_1", error: { message: "bad args" } } });
    expect(reply.parts).toEqual([
      { kind: "tool", id: "call_1", name: "write", status: "failed", patches: [], error: "bad args" },
    ]);
  });

  it("marks the reply with the terminal event", () => {
    expect(applyEvent(streaming, { type: "session.execution.succeeded" }).status).toBe("succeeded");
    expect(applyEvent(streaming, { type: "session.execution.failed" }).status).toBe("failed");
    expect(applyEvent(streaming, { type: "session.execution.interrupted" }).status).toBe("interrupted");
  });

  it("adds a pending Form on form.created", () => {
    const next = applyEvent(streaming, {
      type: "form.created",
      data: { form: { id: "frm_1", title: "Questions", fields: [] } },
    });
    expect(next.forms).toEqual([{ id: "frm_1", title: "Questions", fields: [] }]);
  });

  it.each(["form.replied", "form.cancelled"])("removes the Form on %s", (type) => {
    const open: Reply = { ...streaming, forms: [{ id: "frm_1", fields: [] }, { id: "frm_2", fields: [] }] };
    expect(applyEvent(open, { type, data: { id: "frm_1", sessionID: "ses_1" } }).forms).toEqual([
      { id: "frm_2", fields: [] },
    ]);
  });

  it("keeps the live flag through deltas and the terminal event", () => {
    const live: Reply = { ...streaming, live: true };
    expect(applyEvent(live, { type: "session.text.delta", data: { delta: "a" } }).live).toBe(true);
    expect(applyEvent(live, { type: "session.execution.succeeded" }).live).toBe(true);
  });

  it("ignores unrelated events", () => {
    expect(applyEvent(streaming, { type: "session.unrelated" })).toBe(streaming);
  });

  it("ignores malformed Form frames instead of throwing", () => {
    expect(applyEvent(streaming, { type: "form.created", data: {} })).toBe(streaming);
    expect(applyEvent(streaming, { type: "form.replied" })).toBe(streaming);
  });
});

describe("toBlocks", () => {
  it("groups consecutive reasoning and tool parts into one work block", () => {
    const parts = [
      { kind: "text" as const, key: "0", text: "开始" },
      { kind: "reasoning" as const, key: "1", text: "想" },
      { kind: "tool" as const, id: "c", name: "edit", status: "done" as const, patches: [] },
      { kind: "text" as const, key: "3", text: "结束" },
    ];
    expect(toBlocks(parts)).toEqual([
      { kind: "text", text: "开始" },
      { kind: "work", parts: [parts[1], parts[2]] },
      { kind: "text", text: "结束" },
    ]);
  });
});

describe("finishReply", () => {
  it("closes a streaming reply and drops its pending Forms", () => {
    const open: Reply = { parts: [], status: "streaming", forms: [{ id: "frm_1", fields: [] }] };
    expect(finishReply(open, "interrupted")).toEqual({ parts: [], status: "interrupted", forms: [] });
  });

  it("keeps a reply that already reached a terminal state", () => {
    const done: Reply = { parts: [], status: "succeeded", forms: [] };
    expect(finishReply(done, "failed")).toBe(done);
  });
});

describe("latestSubagentIds", () => {
  const subagent = (id: string, sessionID?: string): Message => ({
    role: "agent",
    reply: {
      parts: [{ kind: "tool", id, name: "subagent", status: "done", patches: [], subagentSessionID: sessionID }],
      status: "succeeded",
      forms: [],
    },
  });

  it("keeps only the newest call per child session", () => {
    const messages = [subagent("c1", "ses_a"), subagent("c2", "ses_b"), subagent("c3", "ses_a")];
    expect(latestSubagentIds(messages)).toEqual(new Set(["c2", "c3"]));
  });

  it("keeps every parallel call that has no child session yet", () => {
    const messages = [subagent("c1"), subagent("c2")];
    expect(latestSubagentIds(messages)).toEqual(new Set(["c1", "c2"]));
  });
});

describe("updateLastAgent", () => {
  it("updates only the trailing agent message", () => {
    const messages: Message[] = [
      { role: "user", text: "hi" },
      { role: "agent", reply: streaming },
    ];
    const next = updateLastAgent(messages, (r) => ({ ...r, status: "failed" }));
    expect(next[1]).toEqual({ role: "agent", reply: { parts: [], status: "failed", forms: [] } });
    expect(next[0]).toBe(messages[0]);
  });

  it("leaves the list unchanged when the last message is from the user", () => {
    const messages: Message[] = [{ role: "user", text: "hi" }];
    expect(updateLastAgent(messages, (r) => r)).toBe(messages);
  });
});
