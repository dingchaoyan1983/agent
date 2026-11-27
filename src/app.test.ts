import { describe, it, expect } from "vitest";
import { Readable } from "node:stream";
import { createApp } from "./app.ts";
import type { FormResult } from "./forms.ts";
import type { SendResult } from "./sessions.ts";

const sessionsStub = (over: Record<string, unknown> = {}) => ({
  create: async () => "ses_1",
  send: async (): Promise<SendResult> => ({
    kind: "started",
    sse: {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      body: Readable.from(["data: {}\n\n"]) as any,
    },
  }),
  history: async () => ({ kind: "ok", page: { data: [{ type: "user", text: "hi" }], cursor: {} } }),
  interrupt: async () => ({ kind: "interrupted" }),
  ...over,
});

const recording = (calls: unknown[]) => async (...args: unknown[]): Promise<FormResult> => {
  calls.push(args);
  return { kind: "ok" };
};

const formsStub = (over: Record<string, unknown> = {}) => ({
  reply: async (): Promise<FormResult> => ({ kind: "ok" }),
  cancel: async (): Promise<FormResult> => ({ kind: "ok" }),
  ...over,
});

const deps = (over: Partial<Parameters<typeof createApp>[0]> = {}) =>
  ({
    verify: async (t: string) => (t === "good" ? { userId: "alice" } : null),
    workspaces: { provision: async (userId: string) => ({ directory: `/ws/${userId}` }) },
    oauth: {
      start: (_u: string, s: string) => `http://auth.local/authorize?server=${s}`,
      complete: async () => ({ userId: "alice", server: "secure" }),
      accessToken: async () => "AT",
    },
    sessions: sessionsStub(),
    forms: formsStub(),
    ...over,
  }) as unknown as Parameters<typeof createApp>[0];

async function withServer<T>(app: ReturnType<typeof createApp>, fn: (base: string) => Promise<T>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    return await fn(base);
  } finally {
    server.close();
  }
}

const postMessage = (base: string, id: string) =>
  fetch(`${base}/sessions/${id}/messages`, {
    method: "POST",
    headers: { cookie: "admin-token=good", "content-type": "application/json" },
    body: JSON.stringify({ text: "hi" }),
  });

const postJson = (base: string, path: string, body: unknown) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { cookie: "admin-token=good", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("routes", () => {
  it("serves /health without a token", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok" });
    });
  });

  it("rejects requests without a valid admin-token", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/workspace`, { method: "POST" });
      expect(res.status).toBe(401);
    });
  });

  it("provisions the workspace for the authenticated user", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/workspace`, { method: "POST", headers: { cookie: "admin-token=good" } });
      expect(await res.json()).toEqual({ directory: "/ws/alice" });
    });
  });

  it("returns 400 for an invalid body before touching the session", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({ send: async (...args: unknown[]) => void calls.push(args) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_x/messages", {});
      expect(res.status).toBe(400);
      expect(calls).toEqual([]);
    });
  });

  it.each([
    [{ kind: "not-found" }, 404, { error: "not found" }],
    [{ kind: "busy" }, 409, { error: "session is busy" }],
    [{ kind: "auth-required", servers: ["secure"] }, 428, { error: "authorization required", servers: ["secure"] }],
    [{ kind: "mcp-unavailable", servers: ["secure"] }, 502, { error: "mcp unavailable", servers: ["secure"] }],
  ])("maps the send result %j to status %i", async (result, status, body) => {
    const sessions = sessionsStub({ send: async () => result });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await postMessage(base, "ses_1");
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual(body);
    });
  });

  it("streams the SSE body when the Run starts", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postMessage(base, "ses_1");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(await res.text()).toContain("data: {}");
    });
  });

  it("passes the user, session and text to send", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      send: async (...args: unknown[]) => {
        calls.push(args.slice(0, 3));
        return { kind: "busy" };
      },
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await postMessage(base, "ses_1");
      expect(calls).toEqual([["alice", "ses_1", "hi"]]);
    });
  });

  it("forwards a Form reply to the forms module and returns 204", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ reply: recording(calls) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/reply", { answer: { q0: "README.md" } });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1", "frm_1", { q0: "README.md" }]]);
    });
  });

  it("returns 400 for a reply without an answer object, without calling the forms module", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ reply: recording(calls) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/reply", { answer: "x" });
      expect(res.status).toBe(400);
      expect(calls).toEqual([]);
    });
  });

  it.each([
    [{ kind: "not-found" }, 404, { error: "表单不存在或已结束" }],
    [{ kind: "invalid-answer" }, 400, { error: "答案不符合表单定义" }],
    [{ kind: "conflict" }, 409, { error: "表单已失效或已被处理" }],
  ])("maps the Form result %j to status %i for reply and cancel", async (result, status, body) => {
    const forms = formsStub({ reply: async () => result, cancel: async () => result });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      for (const action of ["reply", "cancel"]) {
        const res = await postJson(base, `/sessions/ses_1/forms/frm_1/${action}`, { answer: { q0: "a" } });
        expect(res.status).toBe(status);
        expect(await res.json()).toEqual(body);
      }
    });
  });

  it("forwards a Form cancel with an optional message and returns 204", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ cancel: recording(calls) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/cancel", { message: "不需要了" });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1", "frm_1", "不需要了"]]);
    });
  });

  it("returns the message page for the session owner", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/messages?limit=200&order=desc`, {
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [{ type: "user", text: "hi" }], cursor: {} });
    });
  });

  it("passes the parsed query to the sessions module", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({ history: async (...args: unknown[]) => (calls.push(args), { kind: "not-found" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await fetch(`${base}/sessions/ses_1/messages?limit=20&order=asc&cursor=p2`, {
        headers: { cookie: "admin-token=good" },
      });
      await fetch(`${base}/sessions/ses_1/messages?limit=abc`, { headers: { cookie: "admin-token=good" } });
      await fetch(`${base}/sessions/ses_1/messages?limit=500&type=user`, { headers: { cookie: "admin-token=good" } });
      expect(calls).toEqual([
        ["alice", "ses_1", { limit: 20, order: "asc", cursor: "p2", type: undefined }],
        ["alice", "ses_1", { limit: undefined, order: undefined, cursor: undefined, type: undefined }],
        ["alice", "ses_1", { limit: 200, order: undefined, cursor: undefined, type: "user" }],
      ]);
    });
  });

  it("maps a missing session to 404", async () => {
    const sessions = sessionsStub({ history: async () => ({ kind: "not-found" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_x/messages`, { headers: { cookie: "admin-token=good" } });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not found" });
    });
  });

  it("interrupts the session and returns 204", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({
      interrupt: async (...args: unknown[]) => (calls.push(args), { kind: "interrupted" }),
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/interrupt`, {
        method: "POST",
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1"]]);
    });
  });

  it("maps interrupting a missing session to 404", async () => {
    const sessions = sessionsStub({ interrupt: async () => ({ kind: "not-found" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_x/interrupt`, {
        method: "POST",
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(404);
    });
  });
});
