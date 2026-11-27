import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startE2eApp, readEvents, textOf, type Parsed } from "./helpers/e2e-app.ts";

const PROMPT =
  "请使用 question 工具向我提问文件名，选项是 README.md 或 notes.txt。拿到我的回答后，只回复一句话：你选择的文件名是 <文件名>。";
const CANCEL_PROMPT = "请使用 question 工具向我提问文件名，选项是 README.md 或 notes.txt。如果我取消，只回复一句话：已取消。";

describe.skipIf(process.env.E2E !== "1")("form flow over HTTP with real OpenCode", () => {
  let app: Awaited<ReturnType<typeof startE2eApp>>;

  beforeAll(async () => {
    app = await startE2eApp();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  type Form = { id: string; sessionID: string; metadata: { kind: string }; fields: { key: string; options: { value: string }[] }[] };

  async function run(name: string, sessionId: string, text: string, onForm: (form: Form) => Promise<void>): Promise<Parsed[]> {
    const controller = new AbortController();
    const res = await app.startMessage(name, sessionId, text, controller.signal);
    expect(res.status).toBe(200);
    let pending: Promise<void> | undefined;
    const events = await readEvents(
      res,
      (e) => {
        const created = e.find((x) => x.type === "form.created");
        if (created && !pending) pending = onForm(created.data.form as Form);
        const last = e.at(-1)?.type;
        return last === "session.execution.succeeded" || last === "session.execution.failed" || last === "session.execution.interrupted";
      },
      controller,
      180_000,
    );
    await pending;
    return events;
  }

  it("delivers the form, accepts a valid answer, resumes the run, and closes the form", async () => {
    const sessionId = await app.provisionSession("bob");
    const statuses: number[] = [];
    let formId = "";
    const events = await run("bob", sessionId, PROMPT, async (form) => {
      formId = form.id;
      expect(form.sessionID).toBe(sessionId);
      expect(form.metadata.kind).toBe("question");
      expect(form.fields[0].key).toBe("q0");
      expect(form.fields[0].options.map((o) => o.value)).toEqual(expect.arrayContaining(["README.md", "notes.txt"]));
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/reply`, "bob", { answer: { q0: "README.md" } })).status);
    });

    expect(statuses).toEqual([204]);
    const types = events.map((e) => e.type);
    expect(types.indexOf("form.created")).toBeGreaterThan(-1);
    expect(types.indexOf("form.created")).toBeLessThan(types.indexOf("form.replied"));
    expect(types.indexOf("form.replied")).toBeLessThan(types.indexOf("session.execution.succeeded"));
    expect(events.at(-1)?.type).toBe("session.execution.succeeded");
    expect(textOf(events)).toContain("README.md");

    const late = await app.post(`/sessions/${sessionId}/forms/${formId}/reply`, "bob", { answer: { q0: "README.md" } });
    expect(late.status).toBe(404);
  }, 200_000);

  it("rejects an answer of the wrong type with 400 and keeps the form open", async () => {
    const sessionId = await app.provisionSession("carol");
    const statuses: number[] = [];
    const events = await run("carol", sessionId, PROMPT, async (form) => {
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/reply`, "carol", { answer: { q0: 123 } })).status);
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/reply`, "carol", { answer: { q0: "notes.txt" } })).status);
    });

    expect(statuses).toEqual([400, 204]);
    expect(events.at(-1)?.type).toBe("session.execution.succeeded");
    expect(textOf(events)).toContain("notes.txt");
  }, 200_000);

  it("returns 404 when another user tries to answer, and the owner can still answer", async () => {
    const sessionId = await app.provisionSession("dave");
    const statuses: number[] = [];
    const events = await run("dave", sessionId, PROMPT, async (form) => {
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/reply`, "erin", { answer: { q0: "README.md" } })).status);
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/reply`, "dave", { answer: { q0: "README.md" } })).status);
    });

    expect(statuses).toEqual([404, 204]);
    expect(events.at(-1)?.type).toBe("session.execution.succeeded");
  }, 200_000);

  it("cancel with a message emits form.cancelled and the run ends normally", async () => {
    const sessionId = await app.provisionSession("frank");
    const statuses: number[] = [];
    const events = await run("frank", sessionId, CANCEL_PROMPT, async (form) => {
      statuses.push((await app.post(`/sessions/${sessionId}/forms/${form.id}/cancel`, "frank", { message: "不需要了" })).status);
    });

    expect(statuses).toEqual([204]);
    expect(events.map((e) => e.type)).toContain("form.cancelled");
    expect(events.at(-1)?.type).toBe("session.execution.succeeded");
  }, 200_000);
});
