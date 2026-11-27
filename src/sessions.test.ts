import { describe, it, expect } from "vitest";
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
import { createForms, type Forms } from "./forms.ts";
import type { McpAccess, McpResult } from "./mcp.ts";
import { createFakeHost, type FakeHost } from "../test/helpers/fake-host.ts";

const fakeStore = { saveSession: () => {}, sessionOwner: () => "alice" };
const ready = { kind: "ready" } as const;

const makeSessions = (
  fake: FakeHost,
  over: { store?: object; mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: fake.host,
    store: { ...fakeStore, ...over.store } as any,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: fake.host }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });

const sseOf = (result: SendResult) => {
  if (result.kind !== "started") throw new Error(`expected started, got ${result.kind}`);
  return result.sse;
};

const open = async (sessions: ReturnType<typeof makeSessions>, signal = new AbortController().signal) =>
  sseOf(await sessions.send("alice", "ses_1", "hi", signal));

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
  it("creates the Session in the user's Workspace and records its owner", async () => {
    const fake = createFakeHost();
    const saved: unknown[][] = [];
    const sessions = makeSessions(fake, { store: { saveSession: (...args: unknown[]) => saved.push(args) } });
    expect(await sessions.create("alice")).toBe("ses_1");
    expect(fake.log.created).toEqual([{ directory: "/ws/alice", title: "chat", model: { providerID: "p", id: "m" } }]);
    expect(saved).toEqual([["ses_1", "alice"]]);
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

  it("interrupts the OpenCode run when the client disconnects before it ends", async () => {
    const fake = createFakeHost();
    const controller = new AbortController();
    controller.abort();
    await collect((await open(makeSessions(fake), controller.signal)).body);
    expect(fake.log.interrupts).toEqual(["ses_1"]);
  });

  it("prompts the Session with the user's text", async () => {
    const fake = createFakeHost();
    fake.emit(done);
    await collect((await open(makeSessions(fake))).body);
    expect(fake.log.prompts).toEqual([{ sessionId: "ses_1", text: "hi" }]);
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
    sessions.send("alice", "ses_1", "hi", new AbortController().signal);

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
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fake, { store: { sessionOwner: () => "bob" }, mcp });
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

  it("rejects another user's session without querying the host", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake, { store: { sessionOwner: () => "bob" } });
    expect(await sessions.history("alice", "ses_1", {})).toEqual({ kind: "not-found" });
    expect(fake.log.messageQueries).toEqual([]);
  });
});

describe("interrupt", () => {
  it("interrupts the owner's session and rejects other users", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    expect(await sessions.interrupt("alice", "ses_1")).toEqual({ kind: "interrupted" });
    expect(fake.log.interrupts).toEqual(["ses_1"]);
    const other = makeSessions(fake, { store: { sessionOwner: () => "bob" } });
    expect(await other.interrupt("alice", "ses_1")).toEqual({ kind: "not-found" });
    expect(fake.log.interrupts).toEqual(["ses_1"]);
  });
});
