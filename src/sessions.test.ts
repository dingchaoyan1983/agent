import { describe, it, expect } from "vitest";
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
import { FormError } from "./forms.ts";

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
  form = {
    reply: async (input: unknown) => {
      log.replies.push(input);
    },
    cancel: async (input: unknown) => {
      log.cancels.push(input);
    },
  },
) => ({
  events: { subscribe },
  sessions: { prompt: async (input: unknown) => void log.prompts.push(input), create: async () => ({ id: "ses_1" }) },
  mcp: { add: async () => {}, connect: async () => {} },
  session: {
    interrupt: async (input: unknown) => {
      log.interrupts.push(input);
    },
    form,
  },
});

const fakeStore = { listMcpServers: () => [], saveSession: () => {}, sessionOwner: () => "alice" };
const fakeOAuth = { accessToken: async () => null };

const makeSessions = (host: unknown, over: { store?: object; oauth?: object } = {}) =>
  createSessions({
    host: host as any,
    store: { ...fakeStore, ...over.store } as any,
    oauth: { ...fakeOAuth, ...over.oauth } as any,
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });

const sseOf = (result: SendResult) => {
  if (result.kind !== "started") throw new Error(`expected started, got ${result.kind}`);
  return result.sse;
};

const open = async (sessions: ReturnType<typeof makeSessions>, signal = new AbortController().signal) =>
  sseOf(await sessions.send("alice", "ses_1", "hi", signal));

const oauthServer = { name: "s", url: "http://mcp.local", oauth: {} };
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

describe("pending forms", () => {
  it("replies to a pending form and forwards the answer to the SDK", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    await sessions.replyForm("alice", "ses_1", "frm_1", { q0: "README.md" });
    expect(log.replies).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });

  it("cancels a pending form with an optional message", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    await sessions.cancelForm("alice", "ses_1", "frm_1", "不需要了");
    expect(log.cancels).toEqual([{ sessionID: "ses_1", formID: "frm_1", message: "不需要了" }]);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });

  it("rejects an answer that does not match the form, without calling the SDK", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    const err = await sessions.replyForm("alice", "ses_1", "frm_1", { q0: "other.md" }).catch((e) => e);
    expect(err).toBeInstanceOf(FormError);
    expect(err.status).toBe(400);
    expect(log.replies).toEqual([]);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });

  it("returns 404 for another user's form", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    const err = await sessions.replyForm("bob", "ses_1", "frm_1", { q0: "README.md" }).catch((e) => e);
    expect(err.status).toBe(404);
    expect(log.replies).toEqual([]);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });

  it("drops a form once the SDK reports it replied", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    ch.push({ type: "form.replied", data: { id: "frm_1", sessionID: "ses_1", answer: { q0: "README.md" } } });
    await tick();
    const err = await sessions.replyForm("alice", "ses_1", "frm_1", { q0: "README.md" }).catch((e) => e);
    expect(err.status).toBe(404);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });

  it("clears pending forms when the stream ends", async () => {
    const ch = channel();
    const log = newLog();
    const sessions = makeSessions(fakeHost(ch.iterate, log));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
    const err = await sessions.replyForm("alice", "ses_1", "frm_1", { q0: "README.md" }).catch((e) => e);
    expect(err.status).toBe(404);
  });

  it("maps an SDK failure to 409", async () => {
    const ch = channel();
    const log = newLog();
    const failing = {
      reply: async () => {
        throw new Error("form already answered");
      },
      cancel: async () => {},
    };
    const sessions = makeSessions(fakeHost(ch.iterate, log, failing));
    const sse = await open(sessions);
    ch.push(formCreated());
    await tick();
    const err = await sessions.replyForm("alice", "ses_1", "frm_1", { q0: "README.md" }).catch((e) => e);
    expect(err.status).toBe(409);
    ch.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    ch.close();
    await collect(sse.body);
  });
});

describe("send", () => {
  const send = (sessions: ReturnType<typeof makeSessions>) =>
    sessions.send("alice", "ses_1", "hi", new AbortController().signal);

  it("returns not-found for a session owned by someone else, without prompting", async () => {
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([]), log), { store: { sessionOwner: () => "bob" } });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
    expect(log.prompts).toEqual([]);
  });

  it("returns busy while a Run is in progress", async () => {
    const ch = channel();
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()));
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    ch.push(done);
    ch.close();
    await collect(first.body);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const ch = channel();
    const slowOAuth = {
      accessToken: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return "t";
      },
    };
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: slowOAuth,
    });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    ch.push(done);
    ch.close();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the missing servers and releases the Session", async () => {
    let token: string | null = null;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: { accessToken: async () => token },
    });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    token = "t";
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when the authorization check throws", async () => {
    let fail = true;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: {
        accessToken: async () => {
          if (fail) throw new Error("token endpoint down");
          return "t";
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
