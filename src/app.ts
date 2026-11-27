import Koa from "koa";
import Router from "@koa/router";
import bodyParser from "koa-bodyparser";
import { z } from "zod";
import { requireUser, type Verify } from "./auth.ts";
import { FormError } from "./forms.ts";
import type { SendResult } from "./sessions.ts";

const MessageBody = z.object({ text: z.string().min(1) });
const FormReplyBody = z.object({ answer: z.record(z.string(), z.unknown()) });
const FormCancelBody = z.object({ message: z.string().optional() });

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
    send(userId: string, sessionId: string, text: string, signal: AbortSignal): Promise<SendResult>;
    replyForm(userId: string, sessionId: string, formId: string, answer: unknown): Promise<void>;
    cancelForm(userId: string, sessionId: string, formId: string, message?: string): Promise<void>;
  };
}) {
  const app = new Koa();
  const router = new Router();
  const auth = requireUser(deps.verify);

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

  router.post("/sessions", auth, async (ctx) => {
    ctx.body = { sessionId: await deps.sessions.create(ctx.state.userId) };
  });

  router.post("/sessions/:id/messages", auth, async (ctx) => {
    const parsed = MessageBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "text is required" };
      return;
    }
    const controller = new AbortController();
    ctx.res.on("close", () => controller.abort());
    const result = await deps.sessions.send(ctx.state.userId, ctx.params.id, parsed.data.text, controller.signal);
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
    try {
      await deps.sessions.replyForm(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.answer);
      ctx.status = 204;
    } catch (err) {
      if (!(err instanceof FormError)) throw err;
      ctx.status = err.status;
      ctx.body = { error: err.message };
    }
  });

  router.post("/sessions/:id/forms/:formId/cancel", auth, async (ctx) => {
    const parsed = FormCancelBody.safeParse(ctx.request.body ?? {});
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "invalid cancel body" };
      return;
    }
    try {
      await deps.sessions.cancelForm(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.message);
      ctx.status = 204;
    } catch (err) {
      if (!(err instanceof FormError)) throw err;
      ctx.status = err.status;
      ctx.body = { error: err.message };
    }
  });

  app.use(bodyParser());
  app.use(router.routes()).use(router.allowedMethods());
  return app;
}
