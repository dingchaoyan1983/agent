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
  list: async () => ({ kind: "ok", page: { data: [], cursor: {} } }),
  remove: async () => ({ kind: "done" }),
  ...over,
});

const recording = (calls: unknown[]) => async (...args: unknown[]): Promise<FormResult> => {
  calls.push(args);
  return { kind: "ok" };
};

const formsStub = (over: Record<string, unknown> = {}) => ({
  reply: async (): Promise<FormResult> => ({ kind: "ok" }),
  cancel: async (): Promise<FormResult> => ({ kind: "ok" }),
  pending: async (): Promise<unknown[]> => [],
  ...over,
});

const deps = (over: Partial<Parameters<typeof createApp>[0]> = {}) =>
  ({
    verify: async (t: string) => (t === "good" ? { userId: "alice" } : null),
    workspaces: { provision: async (userId: string) => ({ directory: `/ws/${userId}` }) },
    mcp: {
      list: async () => [],
      authorize: async () => ({ attemptID: "att_1", url: "http://auth/1", instructions: "", mode: "auto" }),
      authorizeStatus: async () => ({ status: "pending" }),
      authorizeComplete: async () => true,
      authorizeCancel: async () => {},
      add: async () => "ok" as const,
      remove: async () => true,
      setDisabled: async () => true,
    },
    sessions: sessionsStub(),
    forms: formsStub(),
    limits: { maxBytes: 16, maxCount: 2 },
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

  it("returns the MCP status for the signed-in user", async () => {
    const entry = {
      name: "a",
      url: "http://a",
      oauth: true,
      authorized: false,
      disabled: false,
      configDisabled: false,
      personal: false,
      status: "idle",
    };
    const mcp = { list: async () => [entry] };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const res = await fetch(`${base}/mcp`, { headers: { cookie: "admin-token=good" } });
      expect(await res.json()).toEqual({ data: [entry] });
    });
  });

  it("starts an MCP authorization attempt", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/mcp/example/authorize`, {
        method: "POST",
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        attemptID: "att_1",
        url: "http://auth/1",
        instructions: "",
        mode: "auto",
      });
    });
  });

  describe("OAuth callback route", () => {
    const callback = (base: string, query = "code=c1&state=s1") => fetch(`${base}/mcp/oauth/callback?${query}`);

    it("hands the browser callback to the MCP layer without an admin-token", async () => {
      const queries: string[] = [];
      const mcp = { authorizeCallback: async (query: string) => (queries.push(query), true) };
      await withServer(createApp(deps({ mcp } as any)), async (base) => {
        const res = await callback(base);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        expect(queries).toEqual(["?code=c1&state=s1"]);
      });
    });

    it("answers 404 for an unknown or expired state, without echoing the query", async () => {
      const mcp = { authorizeCallback: async () => false };
      await withServer(createApp(deps({ mcp } as any)), async (base) => {
        const res = await callback(base, "code=secret-code&state=nope");
        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain("secret-code");
      });
    });

    it("answers 400 when the SDK rejects the callback", async () => {
      const mcp = {
        authorizeCallback: async () => {
          throw new Error("different sign-in");
        },
      };
      await withServer(createApp(deps({ mcp } as any)), async (base) => {
        expect((await callback(base)).status).toBe(400);
      });
    });
  });

  it("adds a personal MCP server", async () => {
    const calls: unknown[] = [];
    const mcp = {
      list: async () => [],
      add: async (userId: string, input: unknown) => {
        calls.push({ userId, input });
        return "ok" as const;
      },
    };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { cookie: "admin-token=good", "content-type": "application/json" },
        body: JSON.stringify({ name: "mine", url: "http://a" }),
      });
      expect(res.status).toBe(201);
      expect(calls).toEqual([{ userId: "alice", input: { name: "mine", url: "http://a", oauth: true } }]);
    });
  });

  it("passes auth_server_metadata_url through and treats an empty one as absent", async () => {
    const calls: unknown[] = [];
    const mcp = {
      list: async () => [],
      add: async (_userId: string, input: unknown) => {
        calls.push(input);
        return "ok" as const;
      },
    };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const post = (body: unknown) =>
        fetch(`${base}/mcp`, {
          method: "POST",
          headers: { cookie: "admin-token=good", "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      expect((await post({ name: "a", url: "http://a", auth_server_metadata_url: "http://m" })).status).toBe(201);
      expect((await post({ name: "b", url: "http://b", auth_server_metadata_url: "" })).status).toBe(201);
      expect(calls).toEqual([
        { name: "a", url: "http://a", oauth: true, auth_server_metadata_url: "http://m" },
        { name: "b", url: "http://b", oauth: true },
      ]);
    });
  });

  it("adds and removes a global MCP server through /admin/mcp", async () => {
    let result: "ok" | "invalid" | "exists" = "ok";
    let removed = true;
    const calls: unknown[] = [];
    const mcp = {
      list: async () => [],
      addGlobal: async (input: unknown) => {
        calls.push(input);
        return result;
      },
      removeGlobal: (name: string) => {
        calls.push(name);
        return removed;
      },
    };
    const headers = { cookie: "admin-token=good", "content-type": "application/json" };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const post = (body: unknown) =>
        fetch(`${base}/admin/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
      const del = (name: string) => fetch(`${base}/admin/mcp/${name}`, { method: "DELETE", headers });

      expect((await post({ name: "shared", url: "http://s", auth_server_metadata_url: "http://m" })).status).toBe(201);
      expect(calls).toEqual([{ name: "shared", url: "http://s", oauth: true, auth_server_metadata_url: "http://m" }]);

      result = "exists";
      expect((await post({ name: "shared", url: "http://s" })).status).toBe(409);
      result = "invalid";
      expect((await post({ name: "shared", url: "ftp://s" })).status).toBe(400);
      expect((await post({ name: "shared" })).status).toBe(400);

      expect((await del("shared")).status).toBe(204);
      removed = false;
      expect((await del("shared")).status).toBe(404);
    });
  });

  it("requires a login for /admin/mcp", async () => {
    await withServer(createApp(deps()), async (base) => {
      const post = await fetch(`${base}/admin/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "shared", url: "http://s" }),
      });
      const del = await fetch(`${base}/admin/mcp/shared`, { method: "DELETE" });
      expect([post.status, del.status]).toEqual([401, 401]);
    });
  });

  it("does not delete a global MCP server", async () => {
    const mcp = { remove: async () => false };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const res = await fetch(`${base}/mcp/global`, {
        method: "DELETE",
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(404);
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
      expect(calls).toEqual([["alice", "ses_1", { text: "hi", files: [] }]]);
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
    [{ kind: "not-found" }, 404, { error: "Form not found or already closed" }],
    [{ kind: "invalid-answer" }, 400, { error: "Answer does not match the Form definition" }],
    [{ kind: "conflict" }, 409, { error: "Form has expired or already been handled" }],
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
      expect(await res.json()).toEqual({ data: [{ type: "user", text: "hi" }], cursor: {}, forms: [] });
    });
  });

  it("adds the pending Forms to the first page, not to an older one", async () => {
    const pending = [{ id: "frm_1", title: "Questions", fields: [] }];
    const forms = formsStub({ pending: async () => pending });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const first = await (await fetch(`${base}/sessions/ses_1/messages`, { headers: { cookie: "admin-token=good" } })).json();
      expect(first.forms).toEqual(pending);
      const older = await (
        await fetch(`${base}/sessions/ses_1/messages?cursor=p2`, { headers: { cookie: "admin-token=good" } })
      ).json();
      expect(older.forms).toBeUndefined();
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

describe("attachment download and preview", () => {
  const png = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d", "hex"));
  const withAttachment = (result: unknown) => sessionsStub({ attachment: async () => result });
  const get = (base: string, path: string) => fetch(`${base}${path}`, { headers: { cookie: "admin-token=good" } });
  const FILES = "/sessions/ses_1/messages/msg_1/files/0";

  it("serves the bytes as an attachment download", async () => {
    const sessions = withAttachment({ kind: "ok", name: "a.md", bytes: new Uint8Array(Buffer.from("hi")) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await get(base, FILES);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain("attachment");
      expect(res.headers.get("content-disposition")).toContain("a.md");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await res.text()).toBe("hi");
    });
  });

  it("previews an image inline with its sniffed type", async () => {
    const sessions = withAttachment({ kind: "ok", name: "a.png", bytes: png });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await get(base, `${FILES}/preview`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("content-disposition")).toBe("inline");
      expect(res.headers.get("x-preview-truncated")).toBe("false");
    });
  });

  it("truncates long text previews and says so", async () => {
    const sessions = withAttachment({ kind: "ok", name: "a.txt", bytes: new Uint8Array(200 * 1024).fill(0x61) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await get(base, `${FILES}/preview`);
      expect((await res.arrayBuffer()).byteLength).toBe(100 * 1024);
      expect(res.headers.get("x-preview-truncated")).toBe("true");
    });
  });

  it("returns 415 for binary data that cannot be previewed", async () => {
    const sessions = withAttachment({ kind: "ok", name: "a.bin", bytes: new Uint8Array([0xff, 0xfe, 0xfd]) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      expect((await get(base, `${FILES}/preview`)).status).toBe(415);
    });
  });

  it("returns 404 for an unknown attachment or a non-integer index", async () => {
    const sessions = withAttachment({ kind: "not-found" });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      expect((await get(base, FILES)).status).toBe(404);
      expect((await get(base, "/sessions/ses_1/messages/msg_1/files/x")).status).toBe(404);
    });
  });

  it("explains which attachment field is invalid", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", { attachments: [{ name: "a.md" }] });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("附件格式不正确：attachments.0.data");
    });
  });
});

describe("session list and delete routes", () => {
  const cookie = { cookie: "admin-token=good" };

  it("lists the user's sessions with defaults", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      list: async (...args: unknown[]) => (calls.push(args), { kind: "ok", page: { data: [], cursor: {} } }),
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions`, { headers: cookie });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [], cursor: {} });
      expect(calls).toEqual([["alice", { limit: 20, cursor: undefined, search: undefined, archived: false }]]);
    });
  });

  it("clamps limit and parses search and archived", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      list: async (...args: unknown[]) => (calls.push(args), { kind: "ok", page: { data: [], cursor: {} } }),
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await fetch(`${base}/sessions?limit=500&search=abc&archived=true&cursor=c1`, { headers: cookie });
      expect(calls).toEqual([["alice", { limit: 200, cursor: "c1", search: "abc", archived: true }]]);
    });
  });

  it("maps an invalid cursor to 400", async () => {
    const sessions = sessionsStub({
      list: async () => {
        const err = new Error("Invalid cursor");
        err.name = "InvalidCursorError";
        throw err;
      },
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions?cursor=bad`, { headers: cookie });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid cursor" });
    });
  });

  it("deletes a session and returns 204", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({ remove: async (...args: unknown[]) => (calls.push(args), { kind: "done" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1"]]);
    });
  });

  it("maps a busy session to 409 and a host failure to 502", async () => {    const busy = sessionsStub({ remove: async () => ({ kind: "busy" }) });
    await withServer(createApp(deps({ sessions: busy } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "session is busy" });
    });

    const broken = sessionsStub({
      remove: async () => {
        throw new Error("boom");
      },
    });
    await withServer(createApp(deps({ sessions: broken } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "delete failed" });
    });
  });
});

describe("message attachments", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64");

  it("forwards text and converted files to sessions.send", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({
      send: async (...args: unknown[]): Promise<SendResult> => {
        calls.push(args);
        return { kind: "not-found" };
      },
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await postJson(base, "/sessions/ses_1/messages", {
        text: "看这个",
        attachments: [{ name: "a.md", mime: "text/markdown", data: b64("hi") }],
      });
    });
    const [userId, sessionId, input] = calls[0] as unknown[];
    expect({ userId, sessionId, input }).toEqual({
      userId: "alice",
      sessionId: "ses_1",
      input: { text: "看这个", files: [{ uri: `data:text/plain;base64,${b64("hi")}`, name: "a.md" }] },
    });
  });

  it("accepts an attachment without text", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", {
        attachments: [{ name: "a.md", mime: "text/markdown", data: b64("hi") }],
      });
      expect(res.status).toBe(200);
    });
  });

  it("rejects a message with neither text nor attachments", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", { text: "   " });
      expect(res.status).toBe(400);
    });
  });

  it("rejects an attachment that fails validation with its reason", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", {
        attachments: [{ name: "a.exe", mime: "application/octet-stream", data: b64("x") }],
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("不支持的附件类型");
    });
  });
});
