import type { Host, HostEvent, MessageQuery, SessionQuery } from "./host.ts";
import type { McpAccess } from "./mcp.ts";
import { openSse } from "./sse.ts";
import type { Forms } from "./forms.ts";

const TERMINAL = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);

const sessionMissing = (err: unknown) =>
  (err as { name?: string })?.name?.includes("SessionNotFound") || String(err).includes("SessionNotFound");

const isRunning = (session: { time: { busy?: number; idle?: number } }) =>
  session.time.busy !== undefined && (session.time.idle === undefined || session.time.busy > session.time.idle);
// shortcut: a crash that leaves busy without idle keeps the session at 409 until the SDK settles it; add a staleness threshold if that shows up.

export const sessionOf = (event: HostEvent): string | undefined => event.data?.sessionID ?? event.data?.form?.sessionID;

export type SendResult =
  | { kind: "not-found" }
  | { kind: "busy" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "mcp-unavailable"; servers: string[] }
  | { kind: "started"; sse: Pick<ReturnType<typeof openSse>, "headers" | "body"> };

export function createSessions(deps: {
  host: Pick<Host, "events" | "sessions" | "messages">;
  mcp: Pick<McpAccess, "prepare">;
  forms: Pick<Forms, "observe" | "clear">;
  model: { providerID: string; id: string };
  directoryOf: (userId: string) => string | undefined;
}) {
  const runningSessions = new Set<string>();

  const owned = async (userId: string, sessionId: string) => {
    const directory = deps.directoryOf(userId);
    if (!directory) return undefined;
    try {
      const session = await deps.host.sessions.get(sessionId);
      return session.location.directory === directory ? session : undefined;
    } catch (err) {
      if (sessionMissing(err)) return undefined;
      throw err;
    }
  };

  const startRun = (userId: string, sessionId: string, text: string, signal: AbortSignal) => {
    const sse = openSse();
    void (async () => {
      const local = new AbortController();
      const events = deps.host.events(AbortSignal.any([signal, local.signal]))[Symbol.asyncIterator]();
      let terminated = false;
      try {
        const pump = (async () => {
          for (;;) {
            const { value: event, done } = await events.next();
            if (done) break;
            if (sessionOf(event) !== sessionId) continue;
            deps.forms.observe(event, { userId, sessionId });
            sse.send(event);
            if (TERMINAL.has(event.type)) {
              terminated = true;
              break;
            }
          }
        })();
        await deps.host.sessions.prompt({ sessionId, text });
        await pump;
      } catch (err) {
        console.error("prompt failed:", err);
      } finally {
        local.abort();
        deps.forms.clear(sessionId);
        if (signal.aborted && !terminated) {
          await deps.host.sessions
            .interrupt(sessionId)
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
    const session = await owned(userId, sessionId);
    if (!session) return { kind: "not-found" };
    if (runningSessions.has(sessionId)) return { kind: "busy" };
    runningSessions.add(sessionId);
    let streaming = false;
    try {
      const mcp = await deps.mcp.prepare(userId, session.location.directory);
      if (mcp.kind === "auth-required") return { kind: "auth-required", servers: mcp.servers };
      if (mcp.kind === "unavailable") return { kind: "mcp-unavailable", servers: mcp.servers };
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
      const session = await deps.host.sessions.create({ directory, model: deps.model });
      return session.id;
    },

    send,

    async list(userId: string, query: SessionQuery) {
      const directory = deps.directoryOf(userId);
      if (!directory) return { kind: "ok" as const, page: { data: [], cursor: {} } };
      const page = await deps.host.sessions.list({ directory, ...query });
      const data = page.data.map((s) => ({
        id: s.id,
        title: s.title || "未命名",
        createdAt: s.time.created,
        updatedAt: s.time.updated,
        archived: s.time.archived,
      }));
      return { kind: "ok" as const, page: { data, cursor: page.cursor } };
    },

    async remove(userId: string, sessionId: string) {
      const session = await owned(userId, sessionId);
      if (!session) return { kind: "done" as const };
      if (runningSessions.has(sessionId) || isRunning(session)) return { kind: "busy" as const };
      try {
        await deps.host.sessions.remove(sessionId);
      } catch (err) {
        if (await owned(userId, sessionId)) throw err;
      }
      return { kind: "done" as const };
    },

    async history(userId: string, sessionId: string, query: MessageQuery) {
      if (!(await owned(userId, sessionId))) return { kind: "not-found" as const };
      const page = await deps.host.messages.list({ sessionId, ...query });
      return { kind: "ok" as const, page };
    },

    async interrupt(userId: string, sessionId: string) {
      if (!(await owned(userId, sessionId))) return { kind: "not-found" as const };
      await deps.host.sessions.interrupt(sessionId);
      return { kind: "interrupted" as const };
    },
  };
}
