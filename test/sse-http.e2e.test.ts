import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startE2eApp, readEvents, textOf } from "./helpers/e2e-app.ts";

describe.skipIf(process.env.E2E !== "1")("SSE over HTTP with real OpenCode", () => {
  let app: Awaited<ReturnType<typeof startE2eApp>>;

  beforeAll(async () => {
    app = await startE2eApp();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it("streams native session events for a text reply", async () => {
    const sessionId = await app.provisionSession("alice");

    const controller = new AbortController();
    const res = await app.startMessage("alice", sessionId, "请只回复：你好", controller.signal);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");

    const events = await readEvents(res, (e) => e.at(-1)?.type === "session.execution.succeeded", controller, 180_000);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => (e.data?.sessionID ?? e.data?.form?.sessionID) === sessionId)).toBe(true);
    expect(events.map((e) => e.type)).toContain("session.text.delta");
    expect(events.at(-1)?.type).toBe("session.execution.succeeded");
    expect(textOf(events)).toContain("你好");
  }, 200_000);
});
