import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatClient } from "./chat.ts";
import type { Message } from "./reply.ts";

type Handler = (event: { data: string }) => void;

function fakePlatform(saved?: string) {
  const memory = new Map<string, string>(saved ? [["bv-agent.playground.session", saved]] : []);
  let handler: Handler | null = null;
  const stream = {
    get onmessage() {
      return handler;
    },
    set onmessage(value: Handler | null) {
      handler = value;
    },
    close: vi.fn(() => {
      handler = null;
    }),
  };
  return {
    storage: {
      get: (key: string) => memory.get(key) ?? null,
      set: (key: string, value: string) => void memory.set(key, value),
      remove: (key: string) => void memory.delete(key),
    },
    eventStream: vi.fn(() => stream),
    emit(event: unknown) {
      handler?.({ data: JSON.stringify(event) });
    },
    memory,
    stream,
  };
}

function serve(routes: Record<string, (url: string) => Response>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    calls.push(key);
    const route = routes[key];
    if (!route) throw new Error(`unexpected request: ${key}`);
    return route(url);
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createChatClient sessions", () => {
  it("restores the saved session from storage", async () => {
    const platform = fakePlatform("ses_1");
    const calls = serve({
      "POST /workspace": () => new Response(null, { status: 204 }),
      "GET /sessions/ses_1/messages": () => Response.json({ data: [], cursor: {} }),
      "GET /sessions": () => Response.json({ data: [], cursor: {} }),
    });
    const chat = createChatClient({ platform });
    await chat.bootstrap();
    expect(chat.getSnapshot().sessionId).toBe("ses_1");
    expect(platform.memory.get("bv-agent.playground.session")).toBe("ses_1");
    expect(platform.eventStream).toHaveBeenCalledWith("/sessions/events");
    expect(calls).toContain("GET /sessions");
    chat.dispose();
    expect(platform.stream.close).toHaveBeenCalled();
  });

  it("creates a new session when the saved one is gone", async () => {
    const platform = fakePlatform("ses_gone");
    serve({
      "POST /workspace": () => new Response(null, { status: 204 }),
      "GET /sessions/ses_gone/messages": () => Response.json({ error: "not found" }, { status: 404 }),
      "POST /sessions": () => Response.json({ sessionId: "ses_new" }),
      "GET /sessions": () => Response.json({ data: [], cursor: {} }),
    });
    const chat = createChatClient({ platform });
    await chat.bootstrap();
    expect(chat.getSnapshot().sessionId).toBe("ses_new");
    expect(platform.memory.get("bv-agent.playground.session")).toBe("ses_new");
    chat.dispose();
  });

  it("tracks running from the snapshot and execution events", async () => {
    const platform = fakePlatform("ses_1");
    serve({
      "POST /workspace": () => new Response(null, { status: 204 }),
      "GET /sessions/ses_1/messages": () => Response.json({ data: [], cursor: {} }),
      "GET /sessions": () => Response.json({ data: [], cursor: {} }),
    });
    const chat = createChatClient({ platform });
    await chat.bootstrap();
    expect(chat.getSnapshot().live).toBe(false);

    platform.emit({ type: "session.running", data: { running: ["ses_1"] } });
    expect(chat.getSnapshot().live).toBe(true);
    expect(chat.getSnapshot().running.has("ses_1")).toBe(true);

    platform.emit({ type: "session.execution.started", data: { sessionID: "ses_1" } });
    platform.emit({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
    expect(chat.getSnapshot().running.has("ses_1")).toBe(false);
    chat.dispose();
  });

  it("deletes the current session and starts a new one", async () => {
    const platform = fakePlatform("ses_1");
    serve({
      "POST /workspace": () => new Response(null, { status: 204 }),
      "GET /sessions/ses_1/messages": () => Response.json({ data: [], cursor: {} }),
      "GET /sessions": () => Response.json({ data: [], cursor: {} }),
      "DELETE /sessions/ses_1": () => new Response(null, { status: 204 }),
      "POST /sessions": () => Response.json({ sessionId: "ses_new" }),
    });
    const chat = createChatClient({ platform });
    await chat.bootstrap();
    await chat.removeSession("ses_1");
    expect(chat.getSnapshot().sessionId).toBe("ses_new");
    expect(chat.getSnapshot().sessions.some((session) => session.id === "ses_1")).toBe(false);
    chat.dispose();
  });
});

const frames = (...events: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      controller.close();
    },
  });

async function ready(saved = "ses_1") {
  const platform = fakePlatform(saved);
  serve({
    "POST /workspace": () => new Response(null, { status: 204 }),
    "GET /sessions/ses_1/messages": () => Response.json({ data: [], cursor: {} }),
    "GET /sessions": () => Response.json({ data: [], cursor: {} }),
    "POST /sessions/ses_1/interrupt": () => new Response(null, { status: 204 }),
    "POST /sessions/ses_1/messages": () =>
      new Response(
        frames(
          { type: "session.execution.started", data: { sessionID: "ses_1" } },
          {
            type: "session.text.delta",
            data: { sessionID: "ses_1", assistantMessageID: "a1", ordinal: 0, delta: "hi" },
          },
          { type: "session.execution.succeeded", data: { sessionID: "ses_1" } },
        ),
        { status: 200 },
      ),
  });
  const chat = createChatClient({ platform });
  await chat.bootstrap();
  return { chat, platform };
}

describe("createChatClient messages", () => {
  it("appends the user message, streams the reply and clears sending", async () => {
    const { chat } = await ready();
    await chat.send("hello");
    const messages = chat.getMessages("ses_1");
    expect(messages[0]).toMatchObject({ role: "user", text: "hello" });
    expect(messages[1]).toMatchObject({
      role: "agent",
      reply: { status: "succeeded", parts: [{ kind: "text", text: "hi" }] },
    });
    expect(chat.getSnapshot().sending.size).toBe(0);
    chat.dispose();
  });

  it("opens a reply for a round nobody is streaming", async () => {
    const { chat, platform } = await ready();
    platform.emit({ type: "session.execution.started", data: { sessionID: "ses_1" } });
    platform.emit({
      type: "session.text.delta",
      data: { sessionID: "ses_1", assistantMessageID: "a2", ordinal: 0, delta: "later" },
    });
    const messages = chat.getMessages("ses_1");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "agent", reply: { parts: [{ kind: "text", text: "later" }] } });
    chat.dispose();
  });

  it("marks the reply interrupted when the run is stopped", async () => {
    const { chat, platform } = await ready();
    platform.emit({ type: "session.execution.started", data: { sessionID: "ses_1" } });
    await chat.interrupt();
    expect(chat.getMessages("ses_1").at(-1)).toMatchObject({
      role: "agent",
      reply: { status: "interrupted" },
    });
    chat.dispose();
  });

  it("trusts the live set once the running snapshot arrives", async () => {
    const { chat, platform } = await ready();
    const stale = { id: "ses_1", title: "", createdAt: 0, updatedAt: 0, running: true };
    expect(chat.isSessionRunning(stale)).toBe(true);

    platform.emit({ type: "session.running", data: { running: [] } });
    expect(chat.isSessionRunning(stale)).toBe(false);

    platform.emit({ type: "session.execution.started", data: { sessionID: "ses_1" } });
    expect(chat.isSessionRunning(stale)).toBe(true);
    expect(chat.isSessionBusy("ses_1")).toBe(true);
    chat.dispose();
  });

  it("derives live subagent ids once per message list", async () => {
    const { chat } = await ready();
    const messages: Message[] = [
      {
        role: "agent",
        reply: {
          parts: [
            { kind: "tool", id: "call_1", name: "subagent", status: "done", patches: [], subagentSessionID: "ses_child" },
          ],
          status: "succeeded",
          forms: [],
        },
      },
    ];
    const first = chat.getLiveSubagentIds(messages);
    expect(first.has("call_1")).toBe(true);
    expect(chat.getLiveSubagentIds(messages)).toBe(first);
    chat.dispose();
  });

  it("drops a pending Form after it is answered", async () => {
    const platform = fakePlatform("ses_1");
    serve({
      "POST /workspace": () => new Response(null, { status: 204 }),
      "GET /sessions/ses_1/messages": () =>
        Response.json({
          data: [
            { type: "assistant", content: [{ type: "text", text: "q" }] },
            { type: "idle", outcome: "succeeded" },
          ],
          cursor: {},
          forms: [{ id: "frm_1", title: "Q", fields: [] }],
        }),
      "GET /sessions": () => Response.json({ data: [], cursor: {} }),
      "POST /sessions/ses_1/forms/frm_1/reply": () => new Response(null, { status: 204 }),
    });
    const chat = createChatClient({ platform });
    await chat.bootstrap();
    expect(chat.getMessages("ses_1").at(-1)).toMatchObject({ reply: { forms: [{ id: "frm_1" }] } });
    await chat.replyForm("frm_1", { q0: "a" });
    expect(chat.getMessages("ses_1").at(-1)).toMatchObject({ reply: { forms: [] } });
    chat.dispose();
  });
});
