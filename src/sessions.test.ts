import { describe, it, expect } from "vitest";
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
import { createForms, type Forms } from "./forms.ts";
import type { McpAccess, McpResult } from "./mcp.ts";
import { createFakeHost, type FakeHost } from "../test/helpers/fake-host.ts";

const ready = { kind: "ready" } as const;

const makeSessions = (
  fake: FakeHost,
  over: { mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: fake.host,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: fake.host }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });

const foreign = () => createFakeHost({ session: { id: "ses_1", location: { directory: "/ws/bob" } } });

const sseOf = (result: SendResult) => {
  if (result.kind !== "started") throw new Error(`expected started, got ${result.kind}`);
  return result.sse;
};

const open = async (sessions: ReturnType<typeof makeSessions>) =>
  sseOf(await sessions.send("alice", "ses_1", { text: "hi", files: [] }));

const done = { type: "session.execution.succeeded", data: { sessionID: "ses_1" } };

const collect = async (body: NodeJS.ReadableStream) => {
  let out = "";
  for await (const chunk of body) out += chunk;
  return out;
};

const tick = () => new Promise((r) => setTimeout(r, 10));

const formCreated = (id = "frm_1", sessionID = "ses_1") => ({
  type: "form.created",
  data: {
    form: {
      id,
      sessionID,
      fields: [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: false }],
      metadata: { kind: "question" },
    },
  },
});

describe("sessionOf", () => {
  it("reads sessionID from data or from data.form", () => {
    expect(sessionOf({ type: "x", data: { sessionID: "a" } })).toBe("a");
    expect(sessionOf({ type: "x", data: { form: { sessionID: "b" } } })).toBe("b");
    expect(sessionOf({ type: "x", data: {} })).toBeUndefined();
  });
});

describe("create", () => {
  it("creates the Session in the user's Workspace", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    expect(await sessions.create("alice")).toBe("ses_1");
    expect(fake.log.created).toEqual([{ directory: "/ws/alice", model: { providerID: "p", id: "m" } }]);
  });

  it("refuses to create without a provisioned Workspace", async () => {
    const fake = createFakeHost();
    const sessions = createSessions({
      host: fake.host,
      mcp: { prepare: async () => ready },
      forms: createForms({ host: fake.host }),
      model: { providerID: "p", id: "m" },
      directoryOf: () => undefined,
    });
    await expect(sessions.create("alice")).rejects.toThrow("请先初始化 Workspace");
    expect(fake.log.created).toEqual([]);
  });
});

describe("run", () => {
  it("forwards only this session's events and stops at a terminal event", async () => {
    const fake = createFakeHost();
    fake.emit(
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "a" } },
      { type: "session.text.delta", data: { sessionID: "ses_2", delta: "x" } },
      { type: "form.created", data: { form: { sessionID: "ses_1", id: "frm_1" } } },
      done,
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    );
    fake.end();
    const out = await collect((await open(makeSessions(fake))).body);
    expect(out).toContain('"delta":"a"');
    expect(out).not.toContain('"delta":"x"');
    expect(out).toContain("frm_1");
    expect(out).not.toContain('"delta":"after"');
    expect(fake.log.interrupts).toEqual([]);
  });

  it("treats execution.interrupted as terminal and does not interrupt again", async () => {
    const fake = createFakeHost();
    fake.emit(
      { type: "session.execution.interrupted", data: { sessionID: "ses_1" } },
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    );
    fake.end();
    const out = await collect((await open(makeSessions(fake))).body);
    expect(out).toContain("session.execution.interrupted");
    expect(out).not.toContain('"delta":"after"');
    expect(fake.log.interrupts).toEqual([]);
  });

  it("does not interrupt the OpenCode run when the client disconnects", async () => {
    const fake = createFakeHost();
    const body = (await open(makeSessions(fake))).body;
    body.destroy();
    fake.emit(done);
    fake.end();
    await tick();
    expect(fake.log.interrupts).toEqual([]);
  });

  it("prompts the Session with the user's text", async () => {
    const fake = createFakeHost();
    fake.emit(done);
    await collect((await open(makeSessions(fake))).body);
    expect(fake.log.prompts).toEqual([{ sessionId: "ses_1", text: "hi", files: [] }]);
  });
});

describe("Forms during a Run", () => {
  it("hands a created Form to the forms module while the Run is open", async () => {
    const fake = createFakeHost();
    const forms = createForms({ host: fake.host });
    const sse = await open(makeSessions(fake, { forms }));
    fake.emit(formCreated());
    await tick();
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(fake.log.replies).toEqual([{ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } }]);
    fake.emit(done);
    fake.end();
    await collect(sse.body);
  });

  it("clears the Run's Forms when the Run ends", async () => {
    const fake = createFakeHost();
    const forms = createForms({ host: fake.host });
    const sse = await open(makeSessions(fake, { forms }));
    fake.emit(formCreated());
    await tick();
    fake.emit(done);
    fake.end();
    await collect(sse.body);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
  });
});

describe("send", () => {
  const send = (sessions: ReturnType<typeof makeSessions>) =>
    sessions.send("alice", "ses_1", { text: "hi", files: [] });

  const recordingMcp = (result: McpResult = ready) => {
    const calls: unknown[][] = [];
    return {
      calls,
      mcp: {
        prepare: async (...args: unknown[]) => {
          calls.push(args);
          return result;
        },
      } as Pick<McpAccess, "prepare">,
    };
  };

  it("returns not-found for a session owned by someone else, without prompting or preparing MCP", async () => {
    const fake = foreign();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fake, { mcp });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
    expect(fake.log.prompts).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("returns busy while a Run is in progress, without preparing MCP again", async () => {
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fake, { mcp });
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    expect(calls).toHaveLength(1);
    fake.emit(done);
    fake.end();
    await collect(first.body);
  });

  it("prepares MCP for the user's Workspace before starting the Run", async () => {
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    fake.emit(done);
    await collect(sseOf(await send(makeSessions(fake, { mcp }))).body);
    expect(calls).toEqual([["alice", "/ws/alice"]]);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const fake = createFakeHost();
    const slow = {
      prepare: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return ready;
      },
    };
    const sessions = makeSessions(fake, { mcp: slow });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    fake.emit(done);
    fake.end();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the servers and releases the Session", async () => {
    let result: McpResult = { kind: "auth-required", servers: ["s"] };
    const fake = createFakeHost();
    const sessions = makeSessions(fake, { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    expect(fake.log.prompts).toEqual([]);
    result = ready;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("returns mcp-unavailable with the servers, does not start the Run, and releases the Session", async () => {
    let result: McpResult = { kind: "unavailable", servers: ["s"] };
    const fake = createFakeHost();
    const sessions = makeSessions(fake, { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "mcp-unavailable", servers: ["s"] });
    expect(fake.log.prompts).toEqual([]);
    result = ready;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when preparing MCP throws", async () => {
    let fail = true;
    const fake = createFakeHost();
    const sessions = makeSessions(fake, {
      mcp: {
        prepare: async () => {
          if (fail) throw new Error("token endpoint down");
          return ready;
        },
      },
    });
    await expect(send(sessions)).rejects.toThrow("token endpoint down");
    fail = false;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session once the Run ends", async () => {
    const fake = createFakeHost();
    fake.emit(done, done);
    const sessions = makeSessions(fake);
    await collect(sseOf(await send(sessions)).body);
    await collect(sseOf(await send(sessions)).body);
  });
});

describe("history", () => {
  it("returns the page for the owner and forwards the query", async () => {
    const page = [{ type: "user", text: "hi" }];
    const fake = createFakeHost({ messages: page });
    const sessions = makeSessions(fake);
    expect(await sessions.history("alice", "ses_1", { limit: 200, order: "desc" })).toEqual({
      kind: "ok",
      page: { data: page, cursor: {} },
    });
    expect(fake.log.messageQueries).toEqual([{ sessionId: "ses_1", limit: 200, order: "desc" }]);
  });

  it("strips attachment bytes from the history, keeping file names", async () => {
    const fake = createFakeHost({
      messages: [{ type: "user", text: "看", files: [{ name: "a.md", data: "aGk=", mime: "text/plain" }] }],
    });
    const sessions = makeSessions(fake);
    expect(await sessions.history("alice", "ses_1", {})).toEqual({
      kind: "ok",
      page: { data: [{ type: "user", text: "看", files: [{ name: "a.md" }] }], cursor: {} },
    });
  });

  it("rejects another user's session without querying the host", async () => {
    const fake = foreign();
    const sessions = makeSessions(fake);
    expect(await sessions.history("alice", "ses_1", {})).toEqual({ kind: "not-found" });
    expect(fake.log.messageQueries).toEqual([]);
  });
});

describe("attachment", () => {
  const message = { id: "msg_1", type: "user", text: "看", files: [{ name: "a.md", data: "aGk=", mime: "text/plain" }] };

  it("returns the attachment bytes to the owner", async () => {
    const fake = createFakeHost({ message });
    expect(await makeSessions(fake).attachment("alice", "ses_1", "msg_1", 0)).toEqual({
      kind: "ok",
      name: "a.md",
      bytes: new Uint8Array(Buffer.from("hi")),
    });
    expect(fake.log.messageGets).toEqual([{ sessionId: "ses_1", messageId: "msg_1" }]);
  });

  it("returns not-found for another user's session without reading the message", async () => {
    const fake = createFakeHost({ message, session: { id: "ses_1", location: { directory: "/ws/bob" } } });
    expect(await makeSessions(fake).attachment("alice", "ses_1", "msg_1", 0)).toEqual({ kind: "not-found" });
    expect(fake.log.messageGets).toEqual([]);
  });

  it("returns not-found for an index outside the message or a non-user message", async () => {
    const sessions = makeSessions(createFakeHost({ message }));
    expect(await sessions.attachment("alice", "ses_1", "msg_1", 3)).toEqual({ kind: "not-found" });
    const agent = makeSessions(createFakeHost({ message: { id: "msg_2", type: "assistant" } }));
    expect(await agent.attachment("alice", "ses_1", "msg_2", 0)).toEqual({ kind: "not-found" });
  });
});

describe("interrupt", () => {
  it("interrupts the owner's session and rejects other users", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    expect(await sessions.interrupt("alice", "ses_1")).toEqual({ kind: "interrupted" });
    expect(fake.log.interrupts).toEqual(["ses_1"]);
    const otherHost = foreign();
    const other = makeSessions(otherHost);
    expect(await other.interrupt("alice", "ses_1")).toEqual({ kind: "not-found" });
    expect(otherHost.log.interrupts).toEqual([]);
  });
});

describe("list", () => {
  it("lists the Workspace's sessions and falls back for an untitled one", async () => {
    const fake = createFakeHost({
      sessions: [
        { id: "ses_1", title: "杭州周末行程规划", time: { created: 1, updated: 2, archived: 5 } },
        { id: "ses_2", title: "", time: { created: 3, updated: 4 } },
      ],
    });
    expect(await makeSessions(fake).list("alice", { limit: 20, order: "desc" })).toEqual({
      kind: "ok",
      page: {
        data: [
          { id: "ses_1", title: "杭州周末行程规划", createdAt: 1, updatedAt: 2, archived: 5, running: false },
          { id: "ses_2", title: "未命名", createdAt: 3, updatedAt: 4, archived: undefined, running: false },
        ],
        cursor: {},
      },
    });
    expect(fake.log.sessionList).toEqual([{ directory: "/ws/alice", limit: 20, order: "desc", parentID: null }]);
  });

  it("marks a session running only when the host reports an active Run", async () => {
    const fake = createFakeHost({
      sessions: [
        // busy without idle is a crashed Run; the SDK no longer lists it as active.
        { id: "ses_1", title: "僵尸", time: { created: 1, updated: 2, busy: 3 } },
        { id: "ses_2", title: "活跃", time: { created: 3, updated: 4 } },
      ],
      active: ["ses_2"],
    });
    expect(await makeSessions(fake).list("alice", {})).toEqual({
      kind: "ok",
      page: {
        data: [
          { id: "ses_1", title: "僵尸", createdAt: 1, updatedAt: 2, archived: undefined, running: false },
          { id: "ses_2", title: "活跃", createdAt: 3, updatedAt: 4, archived: undefined, running: true },
        ],
        cursor: {},
      },
    });
  });

  it("returns an empty page without a Workspace, without querying the host", async () => {
    const fake = createFakeHost();
    const sessions = createSessions({
      host: fake.host,
      mcp: { prepare: async () => ready },
      forms: createForms({ host: fake.host }),
      model: { providerID: "p", id: "m" },
      directoryOf: () => undefined,
    });
    expect(await sessions.list("alice", {})).toEqual({ kind: "ok", page: { data: [], cursor: {} } });
    expect(fake.log.sessionList).toEqual([]);
  });
});

describe("events", () => {
  it("sends a running snapshot and forwards Run state changes for the Workspace", async () => {
    const fake = createFakeHost({
      sessions: [
        { id: "ses_1", location: { directory: "/ws/alice" }, time: { created: 1, updated: 2, busy: 3, idle: 2 } },
      ],
      active: ["ses_1"],
    });
    const sse = (await makeSessions(fake).events("alice"))!;
    const chunks: string[] = [];
    sse.body.on("data", (chunk) => chunks.push(String(chunk)));
    fake.emit(
      { type: "session.execution.started", data: { sessionID: "ses_1" } },
      { type: "session.execution.succeeded", data: { sessionID: "ses_1" } },
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "x" } },
      { type: "session.synthetic", data: { sessionID: "ses_1", text: "injected" } },
    );
    await tick();
    const out = chunks.join("");
    expect(out).toContain('"type":"session.running"');
    expect(out).toContain('"running":["ses_1"]');
    expect(out).toContain('"type":"session.execution.started"');
    expect(out).toContain('"type":"session.execution.succeeded"');
    expect(out).toContain('"delta":"x"');
    expect(out).not.toContain("injected");
    sse.body.destroy();
    fake.end();
  });

  it("drops Run state changes from another Workspace", async () => {
    const fake = createFakeHost({ session: { id: "ses_1", location: { directory: "/ws/bob" } } });
    const sse = (await makeSessions(fake).events("alice"))!;
    const chunks: string[] = [];
    sse.body.on("data", (chunk) => chunks.push(String(chunk)));
    fake.emit({ type: "session.execution.started", data: { sessionID: "ses_1" } });
    await tick();
    expect(chunks.join("")).not.toContain("session.execution.started");
    sse.body.destroy();
    fake.end();
  });

  it("returns no stream without a Workspace", async () => {
    const fake = createFakeHost();
    const sessions = createSessions({
      host: fake.host,
      mcp: { prepare: async () => ready },
      forms: createForms({ host: fake.host }),
      model: { providerID: "p", id: "m" },
      directoryOf: () => undefined,
    });
    expect(await sessions.events("alice")).toBeUndefined();
  });
});

describe("remove", () => {
  it("deletes the host session for the owner", async () => {
    const fake = createFakeHost();
    expect(await makeSessions(fake).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(fake.log.removes).toEqual(["ses_1"]);
  });

  it("treats another user's session or a missing one as already gone", async () => {
    const other = foreign();
    expect(await makeSessions(other).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(other.log.removes).toEqual([]);

    const missing = createFakeHost({ session: "missing" });
    expect(await makeSessions(missing).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(missing.log.removes).toEqual([]);
  });

  it("refuses to delete a session with a running Run", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    const open = sseOf(await sessions.send("alice", "ses_1", { text: "hi", files: [] }));
    expect(await sessions.remove("alice", "ses_1")).toEqual({ kind: "busy" });
    expect(fake.log.removes).toEqual([]);
    fake.emit(done);
    fake.end();
    await collect(open.body);
  });

  it("refuses to delete a session the host still reports as active", async () => {
    const fake = createFakeHost({ active: ["ses_1"] });
    expect(await makeSessions(fake).remove("alice", "ses_1")).toEqual({ kind: "busy" });
    expect(fake.log.removes).toEqual([]);
  });

  it("deletes a session left busy by a crashed Run", async () => {
    const fake = createFakeHost({
      session: {
        id: "ses_1",
        location: { directory: "/ws/alice" },
        time: { created: 1, updated: 2, busy: 3 },
      },
    });
    expect(await makeSessions(fake).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(fake.log.removes).toEqual(["ses_1"]);
  });

  it("keeps other host failures visible", async () => {
    const broken = createFakeHost({ failRemove: true });
    await expect(makeSessions(broken).remove("alice", "ses_1")).rejects.toThrow("remove boom");
  });

  it("treats a failed remove as done when the session is already gone", async () => {
    const fake = createFakeHost();
    let gets = 0;
    fake.host.sessions.get = async (id) => {
      gets += 1;
      if (gets === 1) return { id, location: { directory: "/ws/alice" }, time: { created: 1, updated: 1 } } as any;
      const err = new Error("Session not found");
      err.name = "SessionNotFoundError";
      throw err;
    };
    fake.host.sessions.remove = async () => {
      throw new Error("drain failed");
    };
    expect(await makeSessions(fake).remove("alice", "ses_1")).toEqual({ kind: "done" });
  });
});
