import Koa, { type Context } from "koa";
import Router from "@koa/router";
import bodyParser from "koa-bodyparser";
import { z } from "zod";
import { requireUser, type Verify } from "./auth.ts";
import { AttachmentBody, bodyLimit, PREVIEW_TEXT_BYTES, previewType, toPromptFiles, type AttachmentLimits, type PromptFile } from "./attachments.ts";
import type { Forms, FormResult } from "./forms.ts";
import type { SendResult } from "./sessions.ts";

const MessageBody = z
  .object({ text: z.string().default(""), attachments: z.array(AttachmentBody).optional() })
  .refine((body) => body.text.trim() !== "" || (body.attachments?.length ?? 0) > 0, {
    message: "文字与附件不能同时为空",
  });
const FormReplyBody = z.object({ answer: z.record(z.string(), z.unknown()) });
const FormCancelBody = z.object({ message: z.string().optional() });

const FORM_FAILURES = {
  "not-found": { status: 404, error: "Form not found or already closed" },
  "invalid-answer": { status: 400, error: "Answer does not match the Form definition" },
  conflict: { status: 409, error: "Form has expired or already been handled" },
} as const;

const respondForm = (ctx: Context, result: FormResult) => {
  if (result.kind === "ok") {
    ctx.status = 204;
    return;
  }
  const failure = FORM_FAILURES[result.kind];
  ctx.status = failure.status;
  ctx.body = { error: failure.error };
};

export function createApp(deps: {
  verify: Verify;
  workspaces: { provision(userId: string): Promise<{ directory: string }> };
  oauth: {
    start(userId: string, server: string): string;
    complete(state: string, code: string): Promise<unknown>;
    accessToken(userId: string, server: string): Promise<string | null>;
  };
  sessions: {
    create(userId: string): Promise<string>;
    send(
      userId: string,
      sessionId: string,
      input: { text: string; files: PromptFile[] },
    ): Promise<SendResult>;
    history(
      userId: string,
      sessionId: string,
      query: { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: string },
    ): Promise<{ kind: "not-found" } | { kind: "ok"; page: unknown }>;
    attachment(
      userId: string,
      sessionId: string,
      messageId: string,
      index: number,
    ): Promise<{ kind: "not-found" } | { kind: "ok"; name: string; bytes: Uint8Array }>;
    interrupt(userId: string, sessionId: string): Promise<{ kind: "not-found" } | { kind: "interrupted" }>;
    list(
      userId: string,
      query: { limit?: number; cursor?: string; search?: string; archived?: boolean },
    ): Promise<{ kind: "ok"; page: unknown }>;
    events(
      userId: string,
    ): Promise<{ headers: Record<string, string>; body: NodeJS.ReadableStream & { destroy(): void } } | undefined>;
    remove(userId: string, sessionId: string): Promise<{ kind: "done" } | { kind: "busy" }>;
  };
  forms: Pick<Forms, "reply" | "cancel">;
  limits: AttachmentLimits;
}) {
  const app = new Koa();
  const router = new Router();
  const auth = requireUser(deps.verify);

  router.get("/health", (ctx) => {
    ctx.body = { status: "ok" };
  });

  router.post("/workspace", auth, async (ctx) => {
    ctx.body = await deps.workspaces.provision(ctx.state.userId);
  });

  router.get("/oauth/:server/start", auth, (ctx) => {
    ctx.body = { authorizationUrl: deps.oauth.start(ctx.state.userId, ctx.params.server) };
  });

  router.get("/oauth/callback", async (ctx) => {
    try {
      await deps.oauth.complete(String(ctx.query.state ?? ""), String(ctx.query.code ?? ""));
      ctx.type = "html";
      ctx.body = "<p>授权完成，可以关闭此页面。</p>";
    } catch (err) {
      console.error("oauth callback failed:", err);
      ctx.status = 400;
      ctx.body = { error: "授权失败，请重新发起授权" };
    }
  });

  router.get("/sessions", auth, async (ctx) => {
    const limit = Number(ctx.query.limit);
    try {
      const result = await deps.sessions.list(ctx.state.userId, {
        limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 20,
        cursor: typeof ctx.query.cursor === "string" ? ctx.query.cursor : undefined,
        search: typeof ctx.query.search === "string" ? ctx.query.search : undefined,
        archived: ctx.query.archived === "true",
      });
      ctx.body = result.page;
    } catch (err) {
      if ((err as { name?: string })?.name?.includes("InvalidCursor")) {
        ctx.status = 400;
        ctx.body = { error: "invalid cursor" };
        return;
      }
      throw err;
    }
  });

  router.get("/sessions/events", auth, async (ctx) => {
    const stream = await deps.sessions.events(ctx.state.userId);
    if (!stream) {
      ctx.status = 404;
      ctx.body = { error: "workspace not initialized" };
      return;
    }
    ctx.status = 200;
    ctx.set(stream.headers);
    ctx.body = stream.body;
    ctx.req.on("close", () => stream.body.destroy());
  });

  router.post("/sessions", auth, async (ctx) => {
    ctx.body = { sessionId: await deps.sessions.create(ctx.state.userId) };
  });

  router.post("/sessions/:id/messages", auth, async (ctx) => {
    const parsed = MessageBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      const issue = parsed.error.issues[0];
      ctx.body = { error: issue.path.length ? `附件格式不正确：${issue.path.join(".")}` : issue.message };
      return;
    }
    const files = toPromptFiles(parsed.data.attachments ?? [], deps.limits);
    if (!files.ok) {
      ctx.status = 400;
      ctx.body = { error: files.error };
      return;
    }
    const controller = new AbortController();
    const result = await deps.sessions.send(
      ctx.state.userId,
      ctx.params.id,
      { text: parsed.data.text, files: files.files },
    );
    switch (result.kind) {
      case "not-found":
        ctx.status = 404;
        ctx.body = { error: "not found" };
        return;
      case "busy":
        ctx.status = 409;
        ctx.body = { error: "session is busy" };
        return;
      case "auth-required":
        ctx.status = 428;
        ctx.body = { error: "authorization required", servers: result.servers };
        return;
      case "mcp-unavailable":
        ctx.status = 502;
        ctx.body = { error: "mcp unavailable", servers: result.servers };
        return;
      case "started":
        ctx.status = 200;
        ctx.set(result.sse.headers);
        ctx.body = result.sse.body;
    }
  });

  router.post("/sessions/:id/forms/:formId/reply", auth, async (ctx) => {
    const parsed = FormReplyBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "answer is required" };
      return;
    }
    respondForm(ctx, await deps.forms.reply(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.answer));
  });

  router.post("/sessions/:id/forms/:formId/cancel", auth, async (ctx) => {
    const parsed = FormCancelBody.safeParse(ctx.request.body ?? {});
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "invalid cancel body" };
      return;
    }
    respondForm(ctx, await deps.forms.cancel(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.message));
  });

  router.get("/sessions/:id/messages", auth, async (ctx) => {
    const limit = Number(ctx.query.limit);
    const order = ctx.query.order === "asc" || ctx.query.order === "desc" ? ctx.query.order : undefined;
    const type = typeof ctx.query.type === "string" ? ctx.query.type : undefined;
    const result = await deps.sessions.history(ctx.state.userId, ctx.params.id, {
      limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : undefined,
      order,
      cursor: typeof ctx.query.cursor === "string" ? ctx.query.cursor : undefined,
      type,
    });
    if (result.kind === "not-found") {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    ctx.body = result.page;
  });

  const attachmentOf = async (ctx: Context) => {
    const index = Number(ctx.params.index);
    if (!Number.isInteger(index) || index < 0) return undefined;
    const result = await deps.sessions.attachment(ctx.state.userId, ctx.params.id, ctx.params.messageId, index);
    return result.kind === "ok" ? result : undefined;
  };

  router.get("/sessions/:id/messages/:messageId/files/:index", auth, async (ctx) => {
    const file = await attachmentOf(ctx);
    if (!file) {
      ctx.status = 404;
      return;
    }
    ctx.attachment(file.name);
    ctx.type = previewType(file.bytes) ?? "application/octet-stream";
    ctx.set("X-Content-Type-Options", "nosniff");
    ctx.body = Buffer.from(file.bytes);
  });

  router.get("/sessions/:id/messages/:messageId/files/:index/preview", auth, async (ctx) => {
    const file = await attachmentOf(ctx);
    if (!file) {
      ctx.status = 404;
      return;
    }
    const type = previewType(file.bytes);
    if (!type) {
      ctx.status = 415;
      ctx.body = { error: "该附件不支持预览" };
      return;
    }
    const image = type.startsWith("image/");
    ctx.type = type;
    ctx.set("Content-Disposition", "inline");
    ctx.set("X-Content-Type-Options", "nosniff");
    ctx.set("X-Preview-Truncated", String(!image && file.bytes.byteLength > PREVIEW_TEXT_BYTES));
    ctx.body = Buffer.from(image ? file.bytes : file.bytes.subarray(0, PREVIEW_TEXT_BYTES));
  });

  router.post("/sessions/:id/interrupt", auth, async (ctx) => {
    const result = await deps.sessions.interrupt(ctx.state.userId, ctx.params.id);
    if (result.kind === "not-found") {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    ctx.status = 204;
  });

  router.delete("/sessions/:id", auth, async (ctx) => {
    try {
      const result = await deps.sessions.remove(ctx.state.userId, ctx.params.id);
      if (result.kind === "busy") {
        ctx.status = 409;
        ctx.body = { error: "session is busy" };
        return;
      }
      ctx.status = 204;
    } catch (err) {
      console.error("delete session failed:", err);
      ctx.status = 502;
      ctx.body = { error: "delete failed" };
    }
  });

  app.use(bodyParser({ jsonLimit: `${bodyLimit(deps.limits)}b` }));
  app.use(router.routes()).use(router.allowedMethods());
  return app;
}
