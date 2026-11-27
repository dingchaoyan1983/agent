import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";
import { openSse } from "./sse.ts";
import { FormError, formApi, validateAnswer, type FormField } from "./forms.ts";

type OAuth = ReturnType<typeof createOAuth>;

const TERMINAL = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);

export const sessionOf = (event: any): string | undefined => event.data?.sessionID ?? event.data?.form?.sessionID;

export type SendResult =
  | { kind: "not-found" }
  | { kind: "busy" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "started"; sse: Pick<ReturnType<typeof openSse>, "headers" | "body"> };

export function createSessions(deps: {
  host: Host;
  store: Store;
  oauth: OAuth;
  model: { providerID: string; id: string };
  directoryOf: (userId: string) => string | undefined;
}) {
  const runningSessions = new Set<string>();
  const forms = new Map<string, { sessionId: string; userId: string; fields: FormField[] }>();

  const missingAuth = async (userId: string) => {
    const out: string[] = [];
    for (const s of deps.store.listMcpServers().filter((s) => s.oauth)) {
      if (!(await deps.oauth.accessToken(userId, s.name))) out.push(s.name);
    }
    return out;
  };

  const registerOAuthServers = async (userId: string, directory: string) => {
    for (const s of deps.store.listMcpServers().filter((s) => s.oauth)) {
      const token = (await deps.oauth.accessToken(userId, s.name))!;
      await deps.host.mcp.add({
        server: s.name,
        location: { directory },
        config: { type: "remote", url: s.url, headers: { Authorization: `Bearer ${token}` } },
      });
      await deps.host.mcp.connect({ server: s.name, location: { directory } });
    }
  };

  const pendingForm = (userId: string, sessionId: string, formId: string) => {
    const entry = forms.get(formId);
    if (!entry || entry.sessionId !== sessionId || entry.userId !== userId) {
      throw new FormError(404, "表单不存在或已结束");
    }
    return entry;
  };

  const startRun = (userId: string, sessionId: string, text: string, signal: AbortSignal) => {
    const directory = deps.directoryOf(userId)!;
    const sse = openSse();
    void (async () => {
      const local = new AbortController();
      const events = deps.host.events
        .subscribe({ signal: AbortSignal.any([signal, local.signal]) })
        [Symbol.asyncIterator]();
      let terminated = false;
      try {
        await registerOAuthServers(userId, directory);
        const pump = (async () => {
          for (;;) {
            const { value: event, done } = await events.next();
            if (done) break;
            if (sessionOf(event) !== sessionId) continue;
            if (event.type === "form.created") {
              forms.set(event.data.form.id, { sessionId, userId, fields: event.data.form.fields });
            } else if (event.type === "form.replied" || event.type === "form.cancelled") {
              forms.delete(event.data.id);
            }
            sse.send(event);
            if (TERMINAL.has(event.type)) {
              terminated = true;
              break;
            }
          }
        })();
        await deps.host.sessions.prompt({ sessionID: sessionId, text });
        await pump;
      } catch (err) {
        console.error("prompt failed:", err);
      } finally {
        local.abort();
        for (const [id, entry] of forms) if (entry.sessionId === sessionId) forms.delete(id);
        if (signal.aborted && !terminated) {
          await deps.host.session
            .interrupt({ sessionID: sessionId })
            .catch((err: unknown) => console.error("interrupt failed:", err));
        }
        runningSessions.delete(sessionId);
        sse.close();
      }
    })();
    return sse;
  };

  // shortcut: in-process lock, valid for a single gateway instance (ADR-0001); use a shared lock if the gateway is ever scaled out.
  const send = async (userId: string, sessionId: string, text: string, signal: AbortSignal): Promise<SendResult> => {
    if (deps.store.sessionOwner(sessionId) !== userId) return { kind: "not-found" };
    if (runningSessions.has(sessionId)) return { kind: "busy" };
    runningSessions.add(sessionId);
    let streaming = false;
    try {
      const servers = await missingAuth(userId);
      if (servers.length > 0) return { kind: "auth-required", servers };
      const sse = startRun(userId, sessionId, text, signal);
      streaming = true;
      return { kind: "started", sse };
    } finally {
      if (!streaming) runningSessions.delete(sessionId);
    }
  };

  return {
    async create(userId: string): Promise<string> {
      const directory = deps.directoryOf(userId);
      if (!directory) throw new Error("请先初始化 Workspace");
      const session = await deps.host.sessions.create({ location: { directory }, title: "chat", model: deps.model });
      deps.store.saveSession(session.id, userId);
      return session.id;
    },

    send,

    async replyForm(userId: string, sessionId: string, formId: string, answer: unknown): Promise<void> {
      const entry = pendingForm(userId, sessionId, formId);
      const parsed = validateAnswer(entry.fields, answer);
      if (!parsed.success) throw new FormError(400, "答案不符合表单定义");
      try {
        await formApi(deps.host).reply({ sessionID: sessionId, formID: formId, answer: parsed.data });
      } catch (err) {
        console.error("form reply failed:", err);
        throw new FormError(409, "表单已失效或已被处理");
      }
    },

    async cancelForm(userId: string, sessionId: string, formId: string, message?: string): Promise<void> {
      pendingForm(userId, sessionId, formId);
      try {
        await formApi(deps.host).cancel({ sessionID: sessionId, formID: formId, message });
      } catch (err) {
        console.error("form cancel failed:", err);
        throw new FormError(409, "表单已失效或已被处理");
      }
    },
  };
}
