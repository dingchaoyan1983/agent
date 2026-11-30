import { afterEach, describe, it, expect, vi } from "vitest";
import { addMcp, cancelForm, deleteMcp, deleteSession, history, HttpError, interrupt, listMcp, listSessions, readEvents, replyForm, sendMessage, setMcpDisabled, authorizeMcp } from "./api.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readEvents", () => {
  it("emits events even when a frame is split across chunks", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"a"}\n\ndata: {"ty'));
        controller.enqueue(encoder.encode('pe":"b"}\n\n'));
        controller.close();
      },
    });

    const seen: string[] = [];
    await readEvents(body, (event) => seen.push(event.type));
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("sendMessage", () => {
  it("posts text and attachments as JSON", async () => {
    let body: unknown;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response("", { status: 200 });
    });
    const attachments = [{ name: "a.md", data: "aGk=" }];
    await sendMessage("ses_1", { text: "hi", attachments }, new AbortController().signal, () => {});
    expect(body).toEqual({ text: "hi", attachments });
  });
});

describe("replyForm", () => {
  it("posts the answer to the Form reply endpoint", async () => {
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response(null, { status: 204 });
    });

    await replyForm("ses_1", "frm_1", { q0: "a" });
    expect(calls).toEqual([{ url: "/sessions/ses_1/forms/frm_1/reply", body: '{"answer":{"q0":"a"}}' }]);
  });

  it("surfaces the gateway error text for a rejected answer", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "答案不符合表单定义" }, { status: 400 }));
    await expect(replyForm("ses_1", "frm_1", {})).rejects.toThrow("答案不符合表单定义");
  });

  it("maps an unauthorized Form reply to the login message", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "unauthorized" }, { status: 401 }));
    const err = await replyForm("ses_1", "frm_1", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(401);
    expect((err as Error).message).toBe("未登录或 admin-token 无效，请重新填写 token");
  });
});

describe("cancelForm", () => {
  it("posts to the Form cancel endpoint", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(null, { status: 204 });
    });

    await cancelForm("ses_1", "frm_1");
    expect(calls).toEqual(["/sessions/ses_1/forms/frm_1/cancel"]);
  });
});

describe("history", () => {
  it("requests the newest page and returns it unchanged", async () => {
    const calls: string[] = [];
    const page = { data: [{ type: "user", text: "hi" }], cursor: { previous: "p1" } };
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json(page);
    });

    expect(await history("ses_1", { limit: 200, order: "desc" })).toEqual(page);
    expect(calls).toEqual(["/sessions/ses_1/messages?limit=200&order=desc"]);
  });

  it("passes the cursor for older pages", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json({ data: [], cursor: {} });
    });

    await history("ses_1", { cursor: "p1" });
    expect(calls).toEqual(["/sessions/ses_1/messages?cursor=p1"]);
  });

  it("surfaces the gateway error text", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "not found" }, { status: 404 }));
    await expect(history("ses_x")).rejects.toThrow("会话不存在，请新建会话");
  });
});

describe("interrupt", () => {
  it("posts to the interrupt endpoint", async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });

    await interrupt("ses_1");
    expect(calls).toEqual([{ url: "/sessions/ses_1/interrupt", method: "POST" }]);
  });

  it("treats a missing session as already stopped", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "not found" }, { status: 404 }));
    await expect(interrupt("ses_x")).resolves.toBeUndefined();
  });
});

describe("listSessions", () => {
  it("requests the newest page and returns it unchanged", async () => {
    const calls: string[] = [];
    const page = { data: [{ id: "ses_1", title: "会话", createdAt: 1, updatedAt: 2 }], cursor: { previous: "p1" } };
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json(page);
    });

    expect(await listSessions({ limit: 20 })).toEqual(page);
    expect(calls).toEqual(["/sessions?limit=20"]);
  });

  it("passes the cursor for older sessions", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json({ data: [], cursor: {} });
    });

    await listSessions({ cursor: "p1", limit: 20 });
    expect(calls).toEqual(["/sessions?limit=20&cursor=p1"]);
  });

  it("surfaces the gateway error text", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "invalid cursor" }, { status: 400 }));
    await expect(listSessions()).rejects.toThrow("invalid cursor");
  });
});

describe("deleteSession", () => {
  it("sends DELETE and treats 204 as success", async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });

    await deleteSession("ses_1");
    expect(calls).toEqual([{ url: "/sessions/ses_1", method: "DELETE" }]);
  });

  it("explains a running session", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "session is busy" }, { status: 409 }));
    await expect(deleteSession("ses_1")).rejects.toThrow("当前会话正在回复中，请等待或停止");
  });

  it("explains a host failure", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "delete failed" }, { status: 502 }));
    await expect(deleteSession("ses_1")).rejects.toThrow("删除失败，请稍后重试");
  });
});

describe("authorizeMcp", () => {
  it("posts to the MCP authorize endpoint", async () => {
    let url = "";
    vi.stubGlobal("fetch", async (input: string) => {
      url = input;
      return Response.json({ attemptID: "att_1", url: "http://auth/1", instructions: "", mode: "auto" });
    });
    await expect(authorizeMcp("example")).resolves.toMatchObject({ attemptID: "att_1" });
    expect(url).toBe("/mcp/example/authorize");
  });
});

describe("authorization failures", () => {
  it("keeps the servers that need authorization on the error", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "authorization required", servers: ["figma"] }, { status: 428 }),
    );
    const err = await sendMessage("ses_1", { text: "hi", attachments: [] }, new AbortController().signal, () => {}).catch(
      (error: unknown) => error,
    );
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(428);
    expect((err as HttpError).servers).toEqual(["figma"]);
  });
});

describe("listMcp", () => {
  it("returns the MCP status list", async () => {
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
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe("/mcp");
      return Response.json({ data: [entry] });
    });
    await expect(listMcp()).resolves.toEqual([entry]);
  });
});

describe("addMcp", () => {
  it("posts the new server", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = String(init.body);
      return new Response(null, { status: 201 });
    });
    await addMcp({ name: "mine", url: "http://a", oauth: true });
    expect(body).toBe('{"name":"mine","url":"http://a","oauth":true}');
  });

  it("includes auth_server_metadata_url when given", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = String(init.body);
      return new Response(null, { status: 201 });
    });
    await addMcp({ name: "mine", url: "http://a", oauth: true, auth_server_metadata_url: "http://m" });
    expect(body).toBe('{"name":"mine","url":"http://a","oauth":true,"auth_server_metadata_url":"http://m"}');
  });
});

describe("setMcpDisabled", () => {
  it("patches the disabled flag", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = String(init.body);
      return new Response(null, { status: 204 });
    });
    await setMcpDisabled("example", true);
    expect(body).toBe('{"disabled":true}');
  });
});

describe("deleteMcp", () => {
  it("deletes the personal server", async () => {
    let url = "";
    let method = "";
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      url = input;
      method = String(init.method);
      return new Response(null, { status: 204 });
    });
    await deleteMcp("mine");
    expect(url).toBe("/mcp/mine");
    expect(method).toBe("DELETE");
  });
});
