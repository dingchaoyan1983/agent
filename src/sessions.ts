import type { Host, HostEvent, MessageQuery, SessionQuery } from "./host.ts";
import type { McpAccess } from "./mcp.ts";
import { openSse } from "./sse.ts";
import type { Forms } from "./forms.ts";
import type { PromptFile } from "./attachments.ts";

const TERMINAL = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]);

const RUN_STATE = new Set([...TERMINAL, "session.execution.started"]);

// A background subagent can wake a Session after its send stream closed, so the running state is not enough to keep the UI current.
const STREAMED = new Set([
  ...RUN_STATE,
  "session.text.delta",
  "session.reasoning.delta",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
]);

const sessionMissing = (err: unknown) =>
  (err as { name?: string })?.name?.includes("SessionNotFound") || String(err).includes("SessionNotFound");

const isRunning = (session: { time: { busy?: number; idle?: number } }) =>
  session.time.busy !== undefined && (session.time.idle === undefined || session.time.busy > session.time.idle);
// shortcut: a crash that leaves busy without idle keeps the session at 409 until the SDK settles it; add a staleness threshold if that shows up.

// Attachment bytes stay out of history; only names remain.
const withoutAttachmentBytes = (message: unknown) => {
  const { files, ...rest } = message as { files?: { name?: string }[] };
  return files ? { ...rest, files: files.map((file) => ({ name: file.name })) } : message;
};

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

  const startRun = (userId: string, sessionId: string, input: { text: string; files: PromptFile[] }) => {
    const sse = openSse();
    void (async () => {
      const local = new AbortController();
      const events = deps.host.events(local.signal)[Symbol.asyncIterator]();
      try {
        const pump = (async () => {
          for (;;) {
            const { value: event, done } = await events.next();
            if (done) break;
            if (sessionOf(event) !== sessionId) continue;
            deps.forms.observe(event, { userId, sessionId });
            sse.send(event);
            if (TERMINAL.has(event.type)) break;
          }
        })();
        await deps.host.sessions.prompt({ sessionId, text: input.text, files: input.files });
        await pump;
      } catch (err) {
        console.error("prompt failed:", err);
      } finally {
        local.abort();
        deps.forms.clear(sessionId);
        runningSessions.delete(sessionId);
        sse.close();
      }
    })();
    return sse;
  };

  // shortcut: in-process lock, valid for a single gateway instance (ADR-0001); use a shared lock if the gateway is ever scaled out.
  const send = async (userId: string, sessionId: string, input: { text: string; files: PromptFile[] }): Promise<SendResult> => {
    const session = await owned(userId, sessionId);
    if (!session) return { kind: "not-found" };
    if (runningSessions.has(sessionId)) return { kind: "busy" };
    runningSessions.add(sessionId);
    let streaming = false;
    try {
      const mcp = await deps.mcp.prepare(userId, session.location.directory);
      if (mcp.kind === "auth-required") return { kind: "auth-required", servers: mcp.servers };
      if (mcp.kind === "unavailable") return { kind: "mcp-unavailable", servers: mcp.servers };
      const sse = startRun(userId, sessionId, input);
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
      const page = await deps.host.sessions.list({ directory, ...query, parentID: null });
      const data = page.data.map((s) => ({
        id: s.id,
        title: s.title || "未命名",
        createdAt: s.time.created,
        updatedAt: s.time.updated,
        archived: s.time.archived,
        running: isRunning(s),
      }));
      return { kind: "ok" as const, page: { data, cursor: page.cursor } };
    },

    async events(userId: string) {
      const directory = deps.directoryOf(userId);
      if (!directory) return undefined;
      const sse = openSse();
      const local = new AbortController();
      const belongs = new Map<string, boolean>();
      const inDirectory = async (sessionId: string) => {
        const cached = belongs.get(sessionId);
        if (cached !== undefined) return cached;
        try {
          const session = await deps.host.sessions.get(sessionId);
          const ok = session.location.directory === directory;
          belongs.set(sessionId, ok);
          return ok;
        } catch {
          return false;
        }
      };
      sse.body.on("close", () => local.abort());
      void (async () => {
        const events = deps.host.events(local.signal)[Symbol.asyncIterator]();
        try {
          const page = await deps.host.sessions.list({ directory, limit: 200 });
          sse.send({ type: "session.running", data: { running: page.data.filter(isRunning).map((s) => s.id) } });
          for (;;) {
            const { value: event, done } = await events.next();
            if (done) break;
            if (!STREAMED.has(event.type)) continue;
            const sessionId = sessionOf(event);
            if (!sessionId || !(await inDirectory(sessionId))) continue;
            sse.send(event);
          }
        } catch (err) {
          console.error("session events failed:", err);
        } finally {
          local.abort();
          sse.close();
        }
      })();
      return sse;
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
      return { kind: "ok" as const, page: { ...page, data: page.data.map(withoutAttachmentBytes) } };
    },

    async attachment(userId: string, sessionId: string, messageId: string, index: number) {
      if (!(await owned(userId, sessionId))) return { kind: "not-found" as const };
      let message: { type?: string; files?: { name?: string; data?: string }[] } | undefined;
      try {
        message = (await deps.host.messages.get({ sessionId, messageId })) as typeof message;
      } catch (err) {
        if (String(err).includes("NotFound")) return { kind: "not-found" as const };
        throw err;
      }
      const file = message?.type === "user" ? message.files?.[index] : undefined;
      if (!file?.data) return { kind: "not-found" as const };
      return { kind: "ok" as const, name: file.name ?? "附件", bytes: new Uint8Array(Buffer.from(file.data, "base64")) };
    },

    async interrupt(userId: string, sessionId: string) {
      if (!(await owned(userId, sessionId))) return { kind: "not-found" as const };
      await deps.host.sessions.interrupt(sessionId);
      return { kind: "interrupted" as const };
    },
  };
}
