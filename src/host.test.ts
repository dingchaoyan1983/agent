import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { adaptSdk } from "./host.ts";

type Status = { status: string; error?: string } | null;

const stub = (o: { events?: unknown[]; status?: Status; throwOn?: "add" | "connect" | "list" } = {}) => {
  const calls = {
    subscribe: [] as any[],
    create: [] as any[],
    prompt: [] as any[],
    interrupt: [] as any[],
    reply: [] as any[],
    cancel: [] as any[],
    add: [] as any[],
    connect: [] as any[],
    list: [] as any[],
    messages: [] as any[],
    sessionList: [] as any[],
    sessionGet: [] as any[],
    sessionRemove: [] as any[],
    close: 0,
  };
  const status: Status = o.status === undefined ? { status: "connected" } : o.status;
  const sdk = {
    events: {
      subscribe: (input: any) => {
        calls.subscribe.push(input);
        return (async function* () {
          yield* o.events ?? [];
        })();
      },
    },
    sessions: {
      create: async (input: any) => {
        calls.create.push(input);
        return { id: "ses_1", title: "ignored" };
      },
      prompt: async (input: any) => {
        calls.prompt.push(input);
      },
    },
    session: {
      interrupt: async (input: any) => {
        calls.interrupt.push(input);
      },
      list: async (input: any) => {
        calls.sessionList.push(input);
        return sessionPage;
      },
      get: async (input: any) => {
        calls.sessionGet.push(input);
        return sessionPage.data[0];
      },
      remove: async (input: any) => {
        calls.sessionRemove.push(input);
      },
      active: async () => ({ ses_1: { type: "running" } }),
      form: {
        reply: async (input: any) => {
          calls.reply.push(input);
        },
        cancel: async (input: any) => {
          calls.cancel.push(input);
        },
      },
    },
    mcp: {
      add: async (input: any) => {
        if (o.throwOn === "add") throw new Error("add boom");
        calls.add.push(input);
      },
      connect: async (input: any) => {
        if (o.throwOn === "connect") throw new Error("connect boom");
        calls.connect.push(input);
      },
      list: async (input: any) => {
        if (o.throwOn === "list") throw new Error("list boom");
        calls.list.push(input);
        return { data: status ? [{ name: "s", status }] : [] };
      },
    },
    message: {
      list: async (input: any) => {
        calls.messages.push(input);
        return messagePage;
      },
    },
    close: async () => {
      calls.close += 1;
    },
  };
  return { calls, host: adaptSdk(sdk as any) };
};

const connectInput = { directory: "/ws/alice", server: "s", url: "http://s.local/mcp", token: "tok" };
const location = { directory: "/ws/alice" };
const messagePage = { data: [{ type: "user" }], cursor: { previous: "p1" } };
const sessionPage = {
  data: [{ id: "ses_1", title: "会话", location: { directory: "/ws/alice" }, time: { created: 1, updated: 2 } }],
  cursor: {},
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("adaptSdk", () => {
  it("passes the abort signal to the SDK and yields its events untouched", async () => {
    const events = [{ type: "a", data: { x: 1 } }, { type: "b" }];
    const { calls, host } = stub({ events });
    const controller = new AbortController();
    const seen: unknown[] = [];
    for await (const event of host.events(controller.signal)) seen.push(event);
    expect(seen).toEqual(events);
    expect(calls.subscribe).toEqual([{ signal: controller.signal }]);
  });

  it("creates a session in the directory and returns only its id", async () => {
    const { calls, host } = stub();
    const created = await host.sessions.create({ directory: "/ws/alice", title: "chat", model: { providerID: "p", id: "m" } });
    expect(created).toEqual({ id: "ses_1" });
    expect(calls.create).toEqual([{ location, title: "chat", model: { providerID: "p", id: "m" } }]);
  });

  it("maps sessionId to the SDK's sessionID for prompt and interrupt", async () => {
    const { calls, host } = stub();
    await host.sessions.prompt({ sessionId: "ses_1", text: "hi" });
    await host.sessions.interrupt("ses_1");
    expect(calls.prompt).toEqual([{ sessionID: "ses_1", text: "hi" }]);
    expect(calls.interrupt).toEqual([{ sessionID: "ses_1" }]);
  });

  it("passes attachment files through to the SDK prompt", async () => {
    const { calls, host } = stub();
    const files = [{ uri: "data:text/plain;base64,aGk=", name: "a.md" }];
    await host.sessions.prompt({ sessionId: "ses_1", text: "hi", files });
    expect(calls.prompt).toEqual([{ sessionID: "ses_1", text: "hi", files }]);
  });

  it("forwards Form replies and cancels to the SDK's session.form with SDK field names", async () => {
    const { calls, host } = stub();
    await host.forms.reply({ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } });
    await host.forms.cancel({ sessionId: "ses_1", formId: "frm_1", message: "不需要了" });
    expect(calls.reply).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
    expect(calls.cancel).toEqual([{ sessionID: "ses_1", formID: "frm_1", message: "不需要了" }]);
  });

  it("forwards a Form cancel without a message unchanged", async () => {
    const { calls, host } = stub();
    await host.forms.cancel({ sessionId: "ses_1", formId: "frm_1" });
    expect(calls.cancel).toStrictEqual([{ sessionID: "ses_1", formID: "frm_1", message: undefined }]);
  });

  it("adds, connects and checks an MCP server, sending the token as a Bearer header", async () => {
    const { calls, host } = stub();
    expect(await host.mcp.connect(connectInput)).toBe("connected");
    expect(calls.add).toEqual([
      { server: "s", location, config: { type: "remote", url: "http://s.local/mcp", headers: { Authorization: "Bearer tok" } } },
    ]);
    expect(calls.connect).toEqual([{ server: "s", location }]);
    expect(calls.list).toEqual([{ location }]);
  });

  it("maps a server that rejects the token to needs-auth", async () => {
    const { host } = stub({ status: { status: "needs_auth", error: "Unauthorized" } });
    expect(await host.mcp.connect(connectInput)).toBe("needs-auth");
  });

  it.each([
    ["failed", { status: "failed", error: "fetch failed: internal-secret-host" }],
    ["pending", { status: "pending" }],
    ["disabled", { status: "disabled" }],
    ["absent from the list", null],
  ] as [string, Status][])("maps a server that is %s to unavailable", async (_label, status) => {
    const { host } = stub({ status });
    expect(await host.mcp.connect(connectInput)).toBe("unavailable");
  });

  it.each(["add", "connect", "list"] as const)("maps an SDK exception from %s to unavailable instead of throwing", async (throwOn) => {
    const { host } = stub({ throwOn });
    expect(await host.mcp.connect(connectInput)).toBe("unavailable");
  });

  it("delegates close to the SDK", async () => {
    const { calls, host } = stub();
    await host.close();
    expect(calls.close).toBe(1);
  });

  it("forwards a message query to the SDK and returns its page unchanged", async () => {
    const { calls, host } = stub();
    expect(await host.messages.list({ sessionId: "ses_1", limit: 200, order: "desc" })).toBe(messagePage);
    expect(calls.messages).toEqual([{ sessionID: "ses_1", limit: 200, order: "desc", cursor: undefined, type: undefined }]);
  });

  it("passes a pagination cursor through", async () => {
    const { calls, host } = stub();
    await host.messages.list({ sessionId: "ses_1", cursor: "p1" });
    expect(calls.messages).toEqual([{ sessionID: "ses_1", limit: undefined, order: undefined, cursor: "p1", type: undefined }]);
  });

  it("creates a session without a title so the SDK can name it", async () => {
    const { calls, host } = stub();
    await host.sessions.create({ directory: "/ws/alice", model: { providerID: "p", id: "m" } });
    expect(calls.create).toEqual([{ location, title: undefined, model: { providerID: "p", id: "m" } }]);
  });

  it("lists sessions scoped to the directory and forwards the filters", async () => {
    const { calls, host } = stub();
    expect(await host.sessions.list({ directory: "/ws/alice", limit: 20, order: "desc", archived: false })).toBe(sessionPage);
    expect(calls.sessionList).toEqual([
      { directory: "/ws/alice", limit: 20, order: "desc", search: undefined, archived: false, cursor: undefined },
    ]);
  });

  it("maps get and remove to the SDK session calls", async () => {
    const { calls, host } = stub();
    expect((await host.sessions.get("ses_1")).location.directory).toBe("/ws/alice");
    await host.sessions.remove("ses_1");
    expect(calls.sessionGet).toEqual([{ sessionID: "ses_1" }]);
    expect(calls.sessionRemove).toEqual([{ sessionID: "ses_1" }]);
  });

  it("reports the sessions the SDK has an active Run for", async () => {
    const { host } = stub();
    expect(await host.sessions.active()).toEqual(new Set(["ses_1"]));
  });
});
