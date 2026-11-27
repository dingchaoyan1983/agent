import { describe, it, expect } from "vitest";
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
import { createForms, type Forms } from "./forms.ts";
import type { McpAccess, McpResult } from "./mcp.ts";

async function* events(list: unknown[]) {
  for (const e of list) yield e;
}

const channel = () => {
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  const push = (e: unknown) => {
    queue.push(e);
    wake?.();
    wake = null;
  };
  const close = () => {
    closed = true;
    wake?.();
    wake = null;
  };
  async function* iterate() {
    for (;;) {
      if (queue.length) {
        yield queue.shift();
        continue;
      }
      if (closed) return;
      await new Promise<void>((r) => (wake = r));
    }
  }
  return { push, close, iterate };
};

const fakeHost = (
  subscribe: () => AsyncIterable<unknown>,
  log: { interrupts: unknown[]; replies: unknown[]; cancels: unknown[]; prompts: unknown[] },
) => ({
  events: { subscribe },
  sessions: { prompt: async (input: unknown) => void log.prompts.push(input), create: async () => ({ id: "ses_1" }) },
  session: {
    interrupt: async (input: unknown) => {
      log.interrupts.push(input);
    },
    form: {
      reply: async (input: unknown) => void log.replies.push(input),
      cancel: async (input: unknown) => void log.cancels.push(input),
    },
  },
});

const fakeStore = { saveSession: () => {}, sessionOwner: () => "alice" };
const ready = { kind: "ready" } as const;

const makeSessions = (
  host: unknown,
  over: { store?: object; mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: host as any,
    store: { ...fakeStore, ...over.store } as any,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: host as any }),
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
const newLog = () => ({
  interrupts: [] as unknown[],
  replies: [] as unknown[],
  cancels: [] as unknown[],
  prompts: [] as unknown[],
});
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
    expect(sessionOf({ data: { sessionID: "a" } })).toBe("a");
    expect(sessionOf({ data: { form: { sessionID: "b" } } })).toBe("b");
    expect(sessionOf({ data: {} })).toBeUndefined();
  });
});

describe("run", () => {
  it("forwards only this session's events and stops at a terminal event", async () => {
    const list = [
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "a" } },
      { type: "session.text.delta", data: { sessionID: "ses_2", delta: "x" } },
      { type: "form.created", data: { form: { sessionID: "ses_1", id: "frm_1" } } },
      { type: "session.execution.succeeded", data: { sessionID: "ses_1" } },
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    ];
    const log = newLog();
    const sse = await open(makeSessions(fakeHost(() => events(list), log)));
    const out = await collect(sse.body);
    expect(out).toContain('"delta":"a"');
    expect(out).not.toContain('"delta":"x"');
    expect(out).toContain("frm_1");
    expect(out).not.toContain('"delta":"after"');
    expect(log.interrupts).toEqual([]);
  });

  it("treats execution.interrupted as terminal and does not interrupt again", async () => {
    const list = [
      { type: "session.execution.interrupted", data: { sessionID: "ses_1" } },
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    ];
    const log = newLog();
    const sse = await open(makeSessions(fakeHost(() => events(list), log)));
    const out = await collect(sse.body);
    expect(out).toContain("session.execution.interrupted");
    expect(out).not.toContain('"delta":"after"');
    expect(log.interrupts).toEqual([]);
  });

  it("interrupts the OpenCode run when the client disconnects before it ends", async () => {
    const log = newLog();
    const controller = new AbortController();
    controller.abort();
    const sse = await open(makeSessions(fakeHost(() => events([]), log)), controller.signal);
    await collect(sse.body);
    expect(log.interrupts).toEqual([{ sessionID: "ses_1" }]);
  });
});

describe("Forms during a Run", () => {
  it("hands a created Form to the forms module while the Run is open", async () => {
    const ch = channel();
    const log = newLog();
    const host = fakeHost(ch.iterate, log);
    const forms = createForms({ host: host as any });
    const sse = await open(makeSessions(host, { forms }));
    ch.push(formCreated());
    await tick();
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(log.replies).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
    ch.push(done);
    ch.close();
    await collect(sse.body);
  });

  it("clears the Run's Forms when the Run ends", async () => {
    const ch = channel();
    const host = fakeHost(ch.iterate, newLog());
    const forms = createForms({ host: host as any });
    const sse = await open(makeSessions(host, { forms }));
    ch.push(formCreated());
    await tick();
    ch.push(done);
    ch.close();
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
    const log = newLog();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(() => events([]), log), { store: { sessionOwner: () => "bob" }, mcp });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
    expect(log.prompts).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("returns busy while a Run is in progress, without preparing MCP again", async () => {
    const ch = channel();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), { mcp });
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    expect(calls).toHaveLength(1);
    ch.push(done);
    ch.close();
    await collect(first.body);
  });

  it("prepares MCP for the user's Workspace before starting the Run", async () => {
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), { mcp });
    await collect(sseOf(await send(sessions)).body);
    expect(calls).toEqual([["alice", "/ws/alice"]]);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const ch = channel();
    const slow = {
      prepare: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return ready;
      },
    };
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), { mcp: slow });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    ch.push(done);
    ch.close();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the servers and releases the Session", async () => {
    let result: McpResult = { kind: "auth-required", servers: ["s"] };
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([done]), log), { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    expect(log.prompts).toEqual([]);
    result = ready;
    await collect(sseOf(await send(sessions)).body);
  });

  it("returns mcp-unavailable with the servers, does not start the Run, and releases the Session", async () => {
    let result: McpResult = { kind: "unavailable", servers: ["s"] };
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([done]), log), { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "mcp-unavailable", servers: ["s"] });
    expect(log.prompts).toEqual([]);
    result = ready;
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when preparing MCP throws", async () => {
    let fail = true;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      mcp: {
        prepare: async () => {
          if (fail) throw new Error("token endpoint down");
          return ready;
        },
      },
    });
    await expect(send(sessions)).rejects.toThrow("token endpoint down");
    fail = false;
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session once the Run ends", async () => {
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()));
    await collect(sseOf(await send(sessions)).body);
    expect((await send(sessions)).kind).toBe("started");
  });
});
