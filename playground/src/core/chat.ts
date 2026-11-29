import {
  cancelForm as cancelFormApi,
  createSession,
  deleteSession,
  history,
  HttpError,
  interrupt,
  listSessions,
  provisionWorkspace,
  replyForm as replyFormApi,
  sendMessage,
  type OutgoingAttachment,
  type SessionSummary,
} from "./api.ts";
import { createMessageStore } from "./messageStore.ts";
import type { Platform } from "./platform.ts";
import { applyEvent, finishReply, latestSubagentIds, updateLastAgent, type Message } from "./reply.ts";
import type { StreamEvent } from "./sse.ts";

const SESSION_KEY = "bv-agent.playground.session";
const PAGE = 200;
const SESSIONS_PAGE = 20;
const EMPTY: Message[] = [];

const cursorAfter = (data: unknown[], limit: number, previous?: string) =>
  data.length === limit ? previous ?? null : null;

export type ChatState = {
  sessions: SessionSummary[];
  sessionsCursor: string | null;
  sessionId: string | null;
  running: Set<string>;
  sending: Set<string>;
  live: boolean;
};

export type ChatClient = ReturnType<typeof createChatClient>;

export function createChatClient(deps: { platform: Platform }) {
  const { platform } = deps;
  const store = createMessageStore();
  const listeners = new Set<() => void>();
  const aborts = new Map<string, AbortController>();
  const flags = { refreshSeq: 0, older: false, more: false, removing: false };
  let state: ChatState = {
    sessions: [],
    sessionsCursor: null,
    sessionId: null,
    running: new Set(),
    sending: new Set(),
    live: false,
  };
  let stream: ReturnType<Platform["eventStream"]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const emit = () => {
    for (const listener of listeners) listener();
  };
  const patch = (next: Partial<ChatState>) => {
    state = { ...state, ...next };
    emit();
  };
  const remember = (id: string | null) => {
    if (id) platform.storage.set(SESSION_KEY, id);
    else platform.storage.remove(SESSION_KEY);
    patch({ sessionId: id });
  };
  const getMessages = (id: string | null) => (id ? store.get(id)?.messages ?? EMPTY : EMPTY);

  let liveFor: Message[] | undefined;
  let liveIds: Set<string> = new Set();
  const getLiveSubagentIds = (messages: Message[]) => {
    if (messages !== liveFor) {
      liveFor = messages;
      liveIds = latestSubagentIds(messages);
    }
    return liveIds;
  };

  const onEvent = (event: StreamEvent) => {
    if (event.type === "session.running") {
      const ids = (event.data?.running as string[] | undefined) ?? [];
      patch({ running: new Set(ids), live: true });
      return;
    }
    const id = event.data?.sessionID as string | undefined;
    if (!id) return;
    const local = aborts.has(id);
    if (event.type === "session.execution.started") {
      patch({ running: new Set(state.running).add(id) });
      // A background subagent can wake the Session after our send stream closed; that round needs its own reply.
      if (!local)
        store.apply(id, (messages) => [
          ...messages,
          { role: "agent", reply: { parts: [], status: "streaming", forms: [] } },
        ]);
      return;
    }
    if (event.type.startsWith("session.execution.")) {
      const running = new Set(state.running);
      running.delete(id);
      patch({ running });
    }
    // The send stream already applies its own events; only a round nobody is streaming lands here.
    if (!local) store.apply(id, (messages) => updateLastAgent(messages, (reply) => applyEvent(reply, event)));
  };

  const connect = () => {
    if (stream) return;
    const next = platform.eventStream("/sessions/events");
    next.onmessage = (message) => {
      try {
        onEvent(JSON.parse(message.data) as StreamEvent);
      } catch {
        // A malformed frame is dropped; the next snapshot re-syncs the UI.
      }
    };
    stream = next;
  };

  async function refreshSessions() {
    const seq = ++flags.refreshSeq;
    const limit = Math.min(Math.max(SESSIONS_PAGE, state.sessions.length), 200);
    const page = await listSessions({ limit });
    if (seq !== flags.refreshSeq) return;
    const seen = new Set(page.data.map((session) => session.id));
    patch({
      sessions: [...page.data, ...state.sessions.filter((session) => !seen.has(session.id))],
      sessionsCursor:
        cursorAfter(page.data, limit, page.cursor.previous) ??
        (page.data.length > 0 ? state.sessionsCursor : null),
    });
  }

  async function openSession(id: string) {
    if (id === state.sessionId && store.get(id)) return;
    remember(id);
    if (store.get(id)) return;
    try {
      const page = await history(id, { limit: PAGE, order: "desc" });
      store.load(id, page.data, cursorAfter(page.data, PAGE, page.cursor.previous));
      const forms = page.forms;
      if (forms?.length) store.apply(id, (m) => updateLastAgent(m, (r) => ({ ...r, forms })));
    } catch (err) {
      if (err instanceof HttpError && err.status === 404)
        patch({ sessions: state.sessions.filter((session) => session.id !== id) });
      throw err;
    }
  }

  async function newSession() {
    const created = await createSession();
    remember(created);
    store.load(created, [], null);
    void refreshSessions().catch(() => {});
    return created;
  }

  async function removeSession(id: string) {
    if (flags.removing) return;
    flags.removing = true;
    try {
      await deleteSession(id);
      patch({ sessions: state.sessions.filter((session) => session.id !== id) });
      store.clear(id);
      if (id === state.sessionId) {
        remember(null);
        await newSession();
      } else {
        void refreshSessions().catch(() => {});
      }
    } finally {
      flags.removing = false;
    }
  }

  async function moreSessions() {
    const cursor = state.sessionsCursor;
    if (!cursor || flags.more) return;
    flags.more = true;
    const seq = ++flags.refreshSeq;
    try {
      const page = await listSessions({ cursor, limit: SESSIONS_PAGE });
      if (seq !== flags.refreshSeq) return;
      const seen = new Set(state.sessions.map((session) => session.id));
      patch({
        sessions: [...state.sessions, ...page.data.filter((session) => !seen.has(session.id))],
        sessionsCursor: cursorAfter(page.data, SESSIONS_PAGE, page.cursor.previous),
      });
    } finally {
      flags.more = false;
    }
  }

  async function bootstrap() {
    disposed = false;
    await provisionWorkspace();
    connect();
    const saved = platform.storage.get(SESSION_KEY);
    if (saved) {
      try {
        await openSession(saved);
        void refreshSessions().catch(() => {});
        return;
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 404)) throw err;
        platform.storage.remove(SESSION_KEY);
      }
    }
    await newSession();
  }

  const refreshLater = () => {
    if (disposed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      void refreshSessions().catch(() => {});
    }, 2_500);
  };

  async function send(text: string, attachments: OutgoingAttachment[] = []): Promise<boolean> {
    const id = state.sessionId;
    if (!id || aborts.has(id) || flags.removing) return false;
    const controller = new AbortController();
    aborts.set(id, controller);
    patch({ sending: new Set(aborts.keys()) });
    store.apply(id, (messages) => [
      ...messages,
      { role: "user", text, files: attachments.map((attachment) => ({ name: attachment.name })) },
      { role: "agent", reply: { parts: [], status: "streaming", forms: [] } },
    ]);
    try {
      await sendMessage(id, { text, attachments }, controller.signal, (event) => {
        store.apply(id, (messages) => updateLastAgent(messages, (reply) => applyEvent(reply, event)));
      });
      store.apply(id, (messages) => updateLastAgent(messages, (reply) => finishReply(reply, "failed")));
    } catch (err) {
      const stopped = controller.signal.aborted;
      store.apply(id, (messages) =>
        updateLastAgent(messages, (reply) => finishReply(reply, stopped ? "interrupted" : "failed")),
      );
      if (!stopped) throw err;
    } finally {
      aborts.delete(id);
      patch({ sending: new Set(aborts.keys()) });
      if (!disposed) {
        void refreshSessions().catch(() => {});
        refreshLater();
      }
    }
    return true;
  }

  async function loadEarlier() {
    const id = state.sessionId;
    if (!id || flags.older) return;
    const entry = store.get(id);
    if (!entry?.older) return;
    flags.older = true;
    try {
      const page = await history(id, { cursor: entry.older, limit: PAGE, order: "desc" });
      store.prepend(id, page.data, cursorAfter(page.data, PAGE, page.cursor.previous));
    } finally {
      flags.older = false;
    }
  }

  async function interruptRun() {
    const id = state.sessionId;
    if (!id) return;
    aborts.get(id)?.abort();
    await interrupt(id);
    store.apply(id, (messages) => {
      const closed = updateLastAgent(messages, (reply) => finishReply(reply, "interrupted"));
      const last = closed.at(-1);
      return last?.role === "user"
        ? [...closed, { role: "agent", reply: { parts: [], status: "interrupted", forms: [] } }]
        : closed;
    });
  }

  const dropForm = (id: string, formId: string) =>
    store.apply(id, (messages) =>
      updateLastAgent(messages, (reply) => ({
        ...reply,
        forms: reply.forms.filter((form) => form.id !== formId),
      })),
    );

  async function answerForm(formId: string, answer: Record<string, unknown>) {
    const id = state.sessionId;
    if (!id) return;
    await replyFormApi(id, formId, answer);
    dropForm(id, formId);
  }

  async function cancelPendingForm(formId: string) {
    const id = state.sessionId;
    if (!id) return;
    await cancelFormApi(id, formId);
    dropForm(id, formId);
  }

  function dispose() {
    disposed = true;
    stream?.close();
    stream = undefined;
    for (const controller of aborts.values()) controller.abort();
    aborts.clear();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  const isSessionRunning = (session: SessionSummary) =>
    state.running.has(session.id) || (!state.live && session.running === true);

  const isSessionSending = (id: string | null) => (id ? state.sending.has(id) : false);

  const isSessionBusy = (id: string | null) => isSessionSending(id) || (id ? state.running.has(id) : false);

  const isCurrentSession = (id: string | null) => state.sessionId === id;

  return {
    getSnapshot: () => state,
    getMessages,
    getLiveSubagentIds,
    getOlder: (id: string | null) => (id ? store.get(id)?.older ?? null : null),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeMessages: store.subscribe,
    bootstrap,
    openSession,
    newSession,
    removeSession,
    moreSessions,
    loadEarlier,
    send,
    interrupt: interruptRun,
    replyForm: answerForm,
    cancelForm: cancelPendingForm,
    isSessionRunning,
    isSessionSending,
    isSessionBusy,
    isCurrentSession,
    dispose,
  };
}
