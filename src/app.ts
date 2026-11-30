import Koa, { type Context } from "koa";
import Router from "@koa/router";
import bodyParser from "koa-bodyparser";
import { z } from "zod";
import { requireUser, type Verify } from "./auth.ts";
import { AttachmentBody, bodyLimit, PREVIEW_TEXT_BYTES, previewType, toPromptFiles, type AttachmentLimits } from "./attachments.ts";
import type { Forms, FormResult } from "./forms.ts";
import { OAUTH_CALLBACK_PATH, type McpAccess } from "./mcp.ts";
import type { MessageType } from "./host.ts";
import type { createSessions } from "./sessions.ts";
import type { createWorkspaces } from "./workspace.ts";

const MessageBody = z
  .object({ text: z.string().default(""), attachments: z.array(AttachmentBody).optional() })
  .refine((body) => body.text.trim() !== "" || (body.attachments?.length ?? 0) > 0, {
    message: "文字与附件不能同时为空",
  });
const FormReplyBody = z.object({ answer: z.record(z.string(), z.unknown()) });
const FormCancelBody = z.object({ message: z.string().optional() });
const AuthCodeBody = z.object({ code: z.string().optional() });
const McpAddBody = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  oauth: z.boolean().default(true),
  auth_server_metadata_url: z
    .string()
    .optional()
    .transform((value) => value || undefined),
});
const McpDisabledBody = z.object({ disabled: z.boolean() });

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

/** What the HTTP layer needs from the rest of the app; the seam every test stubs. */
export type AppDeps = {
  verify: Verify;
  workspaces: Pick<ReturnType<typeof createWorkspaces>, "provision">;
  mcp: Pick<
    McpAccess,
    | "list"
    | "authorize"
    | "authorizeStatus"
    | "authorizeComplete"
    | "authorizeCancel"
    | "authorizeCallback"
    | "setDisabled"
    | "add"
    | "remove"
    | "addGlobal"
    | "removeGlobal"
  >;
  sessions: ReturnType<typeof createSessions>;
  forms: Pick<Forms, "reply" | "cancel" | "pending">;
  limits: AttachmentLimits;
};

export function createApp(deps: AppDeps) {
  const app = new Koa();
  const router = new Router();
  const auth = requireUser(deps.verify);

  router.get("/health", (ctx) => {
    ctx.body = { status: "ok" };
  });

  router.post("/workspace", auth, async (ctx) => {
    ctx.body = await deps.workspaces.provision(ctx.state.userId);
  });

  router.get("/mcp", auth, async (ctx) => {
    ctx.body = { data: await deps.mcp.list(ctx.state.userId) };
  });

  // Reached by the browser after the authorization server redirects back, so it carries no admin-token;
  // the unguessable one-time `state` is what ties the request to an attempt.
  router.get(OAUTH_CALLBACK_PATH, async (ctx) => {
    const page = (status: number, text: string) => {
      ctx.status = status;
      ctx.type = "text/html; charset=utf-8";
      ctx.body = `<!doctype html><meta charset="utf-8"><title>MCP</title><p>${text}</p>`;
    };
    try {
      if (await deps.mcp.authorizeCallback(ctx.search)) return page(200, "已收到授权结果，请回到应用查看状态，可关闭此页。");
      page(404, "授权请求不存在或已过期，请回到应用重新发起授权。");
    } catch {
      page(400, "授权结果无法处理，请回到应用重新发起授权。");
    }
  });

  const mcpAddRoute =
    (add: (ctx: Context, input: z.infer<typeof McpAddBody>) => Promise<"ok" | "invalid" | "exists">) =>
    async (ctx: Context) => {
      const parsed = McpAddBody.safeParse(ctx.request.body);
      if (!parsed.success) {
        ctx.status = 400;
        ctx.body = { error: "name and url are required" };
        return;
      }
      const result = await add(ctx, parsed.data);
      if (result === "invalid") {
        ctx.status = 400;
        ctx.body = { error: "invalid name or url" };
        return;
      }
      if (result === "exists") {
        ctx.status = 409;
        ctx.body = { error: "mcp already exists" };
        return;
      }
      ctx.status = 201;
    };

  router.post("/mcp", auth, mcpAddRoute((ctx, input) => deps.mcp.add(ctx.state.userId, input)));
  router.post("/admin/mcp", auth, mcpAddRoute((_ctx, input) => deps.mcp.addGlobal(input)));

  router.delete("/mcp/:name", auth, async (ctx) => {
    if (!(await deps.mcp.remove(ctx.state.userId, ctx.params.name))) {
      ctx.status = 404;
      ctx.body = { error: "personal mcp not found" };
      return;
    }
    ctx.status = 204;
  });

  router.delete("/admin/mcp/:name", auth, async (ctx) => {
    if (!deps.mcp.removeGlobal(ctx.params.name)) {
      ctx.status = 404;
      ctx.body = { error: "global mcp not found" };
      return;
    }
    ctx.status = 204;
  });

  router.patch("/mcp/:name", auth, async (ctx) => {
    const parsed = McpDisabledBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "disabled is required" };
      return;
    }
    if (!(await deps.mcp.setDisabled(ctx.state.userId, ctx.params.name, parsed.data.disabled))) {
      ctx.status = 404;
      ctx.body = { error: "mcp not found" };
      return;
    }
    ctx.status = 204;
  });

  router.post("/mcp/:name/authorize", auth, async (ctx) => {
    const attempt = await deps.mcp.authorize(ctx.state.userId, ctx.params.name);
    if (!attempt) {
      ctx.status = 404;
      ctx.body = { error: "mcp not found or has no oauth method" };
      return;
    }
    ctx.body = attempt;
  });

  router.get("/mcp/:name/authorize/:attemptID", auth, async (ctx) => {
    const status = await deps.mcp.authorizeStatus(ctx.state.userId, ctx.params.name, ctx.params.attemptID);
    if (!status) {
      ctx.status = 404;
      ctx.body = { error: "authorization attempt not found" };
      return;
    }
    ctx.body = status;
  });

  router.post("/mcp/:name/authorize/:attemptID/complete", auth, async (ctx) => {
    const parsed = AuthCodeBody.safeParse(ctx.request.body ?? {});
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "invalid body" };
      return;
    }
    const done = await deps.mcp.authorizeComplete(
      ctx.state.userId,
      ctx.params.name,
      ctx.params.attemptID,
      parsed.data.code,
    );
    if (!done) {
      ctx.status = 404;
      ctx.body = { error: "authorization attempt not found" };
      return;
    }
    ctx.status = 204;
  });

  router.delete("/mcp/:name/authorize/:attemptID", auth, async (ctx) => {
    await deps.mcp.authorizeCancel(ctx.state.userId, ctx.params.name, ctx.params.attemptID);
    ctx.status = 204;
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
    // shortcut: the SDK filters unknown types to an empty page; validate against MessageType if a bad filter ever needs a 400.
    const type = typeof ctx.query.type === "string" ? (ctx.query.type as MessageType) : undefined;
    const cursor = typeof ctx.query.cursor === "string" ? ctx.query.cursor : undefined;
    const result = await deps.sessions.history(ctx.state.userId, ctx.params.id, {
      limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : undefined,
      order,
      cursor,
      type,
    });
    if (result.kind === "not-found") {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    // A pending Form is not in the message history, so the first page carries it for the client to render after a reload.
    ctx.body = cursor ? result.page : { ...result.page, forms: await deps.forms.pending(ctx.params.id) };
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
