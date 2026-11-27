import { afterEach, describe, it, expect, vi } from "vitest";
import { cancelForm, HttpError, readEvents, replyForm } from "./api.ts";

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
