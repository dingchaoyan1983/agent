import { describe, it, expect } from "vitest";
import { applyEvent, finishReply, updateLastAgent, type Message, type Reply } from "./reply.ts";

const streaming: Reply = { text: "", status: "streaming", forms: [] };

describe("applyEvent", () => {
  it("appends text deltas while streaming", () => {
    const once = applyEvent(streaming, { type: "session.text.delta", data: { delta: "你" } });
    const twice = applyEvent(once, { type: "session.text.delta", data: { delta: "好" } });
    expect(twice).toEqual({ text: "你好", status: "streaming", forms: [] });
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

  it("ignores unrelated events", () => {
    expect(applyEvent(streaming, { type: "session.unrelated" })).toBe(streaming);
  });

  it("ignores malformed Form frames instead of throwing", () => {
    expect(applyEvent(streaming, { type: "form.created", data: {} })).toBe(streaming);
    expect(applyEvent(streaming, { type: "form.replied" })).toBe(streaming);
  });
});

describe("finishReply", () => {
  it("closes a streaming reply and drops its pending Forms", () => {
    const open: Reply = { text: "a", status: "streaming", forms: [{ id: "frm_1", fields: [] }] };
    expect(finishReply(open, "interrupted")).toEqual({ text: "a", status: "interrupted", forms: [] });
  });

  it("keeps a reply that already reached a terminal state", () => {
    const done: Reply = { text: "a", status: "succeeded", forms: [] };
    expect(finishReply(done, "failed")).toBe(done);
  });
});

describe("updateLastAgent", () => {
  it("updates only the trailing agent message", () => {
    const messages: Message[] = [
      { role: "user", text: "hi" },
      { role: "agent", reply: streaming },
    ];
    const next = updateLastAgent(messages, (r) => ({ ...r, text: "x" }));
    expect(next[1]).toEqual({ role: "agent", reply: { text: "x", status: "streaming", forms: [] } });
    expect(next[0]).toBe(messages[0]);
  });

  it("leaves the list unchanged when the last message is from the user", () => {
    const messages: Message[] = [{ role: "user", text: "hi" }];
    expect(updateLastAgent(messages, (r) => r)).toBe(messages);
  });
});
