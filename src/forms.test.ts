import { describe, it, expect } from "vitest";
import { createForms, validateAnswer } from "./forms.ts";
import { createFakeHost, type FakeHostOptions } from "../test/helpers/fake-host.ts";

const fields = [
  { key: "q0", type: "string", options: [{ value: "README.md" }, { value: "notes.txt" }], custom: false },
  { key: "q1", type: "string", options: [], custom: true },
  { key: "q2", type: "integer", options: [], custom: false },
  { key: "q3", type: "boolean", options: [], custom: false },
  { key: "q4", type: "multiselect", options: [{ value: "a" }, { value: "b" }], custom: false },
];

const valid = { q0: "README.md", q1: "任意文本", q2: 3, q3: true, q4: ["a", "b"] };

describe("validateAnswer", () => {
  it("accepts an answer that matches every field", () => {
    expect(validateAnswer(fields, valid).success).toBe(true);
  });

  it("rejects a non-option value for a closed string field", () => {
    expect(validateAnswer(fields, { ...valid, q0: "other.md" }).success).toBe(false);
  });

  it("accepts free text when the custom flag is true", () => {
    expect(validateAnswer(fields, { ...valid, q1: "任意" }).success).toBe(true);
    const custom = [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: true }];
    expect(validateAnswer(custom, { q0: "other.md" }).success).toBe(true);
  });

  it("rejects a missing field", () => {
    const { q3, ...rest } = valid;
    expect(validateAnswer(fields, rest).success).toBe(false);
  });

  it("rejects an unknown key", () => {
    expect(validateAnswer(fields, { ...valid, extra: "x" }).success).toBe(false);
  });

  it("rejects a non-integer for an integer field", () => {
    expect(validateAnswer(fields, { ...valid, q2: 1.5 }).success).toBe(false);
  });

  it("rejects multiselect values outside the options", () => {
    expect(validateAnswer(fields, { ...valid, q4: ["c"] }).success).toBe(false);
  });

  it("rejects field types the gateway does not support", () => {
    const external = [{ key: "q0", type: "external", options: [], custom: false }];
    expect(validateAnswer(external, { q0: "x" }).success).toBe(false);
  });
});

const run = { userId: "alice", sessionId: "ses_1" };

const formCreated = (id = "frm_1") => ({
  type: "form.created",
  data: {
    form: {
      id,
      sessionID: "ses_1",
      fields: [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: false }],
    },
  },
});

const setup = (options: FakeHostOptions = {}) => {
  const fake = createFakeHost(options);
  return { log: fake.log, forms: createForms({ host: fake.host }) };
};

describe("createForms", () => {
  it("reads the pending Forms from the host, which outlive this module's copy", async () => {
    const pending = [{ id: "frm_1", title: "Questions", fields: [] }];
    const { log, forms } = setup({ forms: pending });
    expect(await forms.pending("ses_1")).toEqual(pending);
    expect(log.formsList).toEqual(["ses_1"]);
  });
  it("replies to a pending Form and forwards the validated answer to the host", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(log.replies).toEqual([{ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } }]);
  });

  it("cancels a pending Form with a message", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.cancel("alice", "ses_1", "frm_1", "不需要了")).toEqual({ kind: "ok" });
    expect(log.cancels).toEqual([{ sessionId: "ses_1", formId: "frm_1", message: "不需要了" }]);
  });

  it("adds a message when a cancel has none, so the SDK ends the Run normally", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    await forms.cancel("alice", "ses_1", "frm_1");
    expect(log.cancels).toEqual([{ sessionId: "ses_1", formId: "frm_1", message: "User cancelled this question" }]);
  });

  it("rejects an answer that does not match the Form, without calling the host", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "other.md" })).toEqual({ kind: "invalid-answer" });
    expect(log.replies).toEqual([]);
  });

  it("returns not-found for another user, another session or an unknown Form", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("bob", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.reply("alice", "ses_2", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.reply("alice", "ses_1", "frm_x", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.cancel("bob", "ses_1", "frm_1")).toEqual({ kind: "not-found" });
    expect(log.replies).toEqual([]);
    expect(log.cancels).toEqual([]);
  });

  it.each(["form.replied", "form.cancelled"])("forgets a Form once the host reports %s", async (type) => {
    const { forms } = setup();
    forms.observe(formCreated(), run);
    forms.observe({ type, data: { id: "frm_1", sessionID: "ses_1" } }, run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
  });

  it("clear forgets only that Session's Forms", async () => {
    const { forms } = setup();
    forms.observe(formCreated("frm_1"), run);
    forms.observe(formCreated("frm_2"), { userId: "alice", sessionId: "ses_2" });
    forms.clear("ses_1");
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect((await forms.reply("alice", "ses_2", "frm_2", { q0: "README.md" })).kind).toBe("ok");
  });

  it("ignores events that are not about Forms", () => {
    const { forms } = setup();
    expect(() => forms.observe({ type: "session.text.delta", data: { sessionID: "ses_1", delta: "a" } }, run)).not.toThrow();
  });

  it("maps a host failure to conflict for both reply and cancel", async () => {
    const { forms } = setup({ failForms: true });
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "conflict" });
    expect(await forms.cancel("alice", "ses_1", "frm_1")).toEqual({ kind: "conflict" });
  });
});
