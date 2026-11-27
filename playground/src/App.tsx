import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  createSession,
  deleteSession,
  history,
  HttpError,
  interrupt,
  listSessions,
  provisionWorkspace,
  sendMessage,
  setAdminToken,
  type SessionSummary,
} from "./api.ts";
import { FormCard } from "./FormCard.tsx";
import { applyEvent, finishReply, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";
import { ReplyBody } from "./ReplyView.tsx";
import { SessionList } from "./SessionList.tsx";
import { mergeOlder, needsInterrupt, toMessages } from "./transcript.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };
// shortcut: one key per browser; a second user on the same browser overwrites it and falls back to a new Session.
const SESSION_KEY = "bv-agent.playground.session";
const PAGE = 200;
const SESSIONS_PAGE = 20;
const NEAR_BOTTOM_PX = 40;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const cursorAfter = (data: unknown[], limit: number, previous?: string) => (data.length === limit ? previous ?? null : null);

export function App() {
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsCursor, setSessionsCursor] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const raw = useRef<unknown[]>([]);
  const sessionRef = useRef<string | null>(null);
  const loadingOlder = useRef(false);
  const loadingMore = useRef(false);
  const loadSeq = useRef(0);
  const refreshSeq = useRef(0);
  const sessionsRef = useRef<SessionSummary[]>([]);
  const sessionsCursorRef = useRef<string | null>(null);
  const removing = useRef(false);
  const refreshTimer = useRef<number | undefined>(undefined);
  const followingRef = useRef(true);
  const transcript = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (following) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, following]);

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) {
      abort.current?.abort();
      setReady(false);
    }
  };

  const remember = (id: string) => {
    sessionRef.current = id;
    setSessionId(id);
    localStorage.setItem(SESSION_KEY, id);
  };

  const bootstrap = async () => {
    try {
      await provisionWorkspace();
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved) {
        try {
          await loadSession(saved);
          setReady(true);
          void refreshSessions();
          return;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
          localStorage.removeItem(SESSION_KEY);
        }
      }
      remember(await createSession());
      raw.current = [];
      setMessages([]);
      setOlder(null);
      setReady(true);
      void refreshSessions();
    } catch (err) {
      showError(err);
    }
  };

  useEffect(() => {
    void bootstrap();
  }, []);

  useEffect(() => {
    sessionsRef.current = sessions;
    sessionsCursorRef.current = sessionsCursor;
  }, [sessions, sessionsCursor]);

  useEffect(() => () => window.clearTimeout(refreshTimer.current), []);

  useEffect(() => {
    const section = transcript.current;
    if (!section) return;
    const observer = new MutationObserver(() => {
      if (followingRef.current) section.scrollTop = section.scrollHeight;
    });
    observer.observe(section, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [ready]);

  const login = async (e: FormEvent) => {
    e.preventDefault();
    setAdminToken(token);
    setError(null);
    await bootstrap();
  };

  const newSession = async () => {
    loadSeq.current += 1;
    setError(null);
    try {
      remember(await createSession());
      raw.current = [];
      setMessages([]);
      setOlder(null);
      void refreshSessions();
    } catch (err) {
      showError(err);
    }
  };

  const loadEarlier = async () => {
    if (!sessionId || !older || loadingOlder.current) return;
    const id = sessionId;
    loadingOlder.current = true;
    try {
      const page = await history(id, { cursor: older, limit: PAGE, order: "desc" });
      if (sessionRef.current !== id) return;
      raw.current = mergeOlder(raw.current, page.data);
      setMessages(toMessages(raw.current, true));
      setOlder(cursorAfter(page.data, PAGE, page.cursor.previous));
    } catch (err) {
      showError(err);
    } finally {
      loadingOlder.current = false;
    }
  };

  const refreshSessions = async () => {
    const seq = ++refreshSeq.current;
    try {
      const limit = Math.min(Math.max(SESSIONS_PAGE, sessionsRef.current.length), 200);
      const page = await listSessions({ limit });
      if (seq !== refreshSeq.current) return;
      setSessions(page.data);
      const next = cursorAfter(page.data, limit, page.cursor.previous);
      setSessionsCursor(next ?? (page.data.length > 0 ? sessionsCursorRef.current : null));
    } catch (err) {
      showError(err);
    }
  };

  const refreshLater = () => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => void refreshSessions(), 2_500);
  };

  const moreSessions = async () => {
    if (!sessionsCursor || loadingMore.current) return;
    const cursor = sessionsCursor;
    const seq = ++refreshSeq.current;
    loadingMore.current = true;
    try {
      const page = await listSessions({ cursor, limit: SESSIONS_PAGE });
      if (seq !== refreshSeq.current) return;
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        return [...prev, ...page.data.filter((s) => !seen.has(s.id))];
      });
      setSessionsCursor(cursorAfter(page.data, SESSIONS_PAGE, page.cursor.previous));
    } catch (err) {
      showError(err);
    } finally {
      loadingMore.current = false;
    }
  };

  const loadSession = async (id: string) => {
    const seq = ++loadSeq.current;
    const page = await history(id, { limit: PAGE, order: "desc" });
    if (seq !== loadSeq.current) return;
    remember(id);
    raw.current = page.data;
    setMessages(toMessages(raw.current, true));
    setOlder(cursorAfter(page.data, PAGE, page.cursor.previous));
  };

  const openSession = async (id: string) => {
    if (busy || id === sessionId) return;
    setError(null);
    try {
      await loadSession(id);
    } catch (err) {
      showError(err);
      if (err instanceof HttpError && err.status === 404) setSessions((prev) => prev.filter((s) => s.id !== id));
    }
  };

  const removeSession = async (session: SessionSummary) => {
    if (removing.current) return;
    if (!window.confirm(`删除会话「${session.title || "未命名"}」？`)) return;
    removing.current = true;
    try {
      await deleteSession(session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      if (session.id === sessionId) {
        loadSeq.current += 1;
        sessionRef.current = null;
        setSessionId(null);
        localStorage.removeItem(SESSION_KEY);
        raw.current = [];
        setMessages([]);
        setOlder(null);
        await newSession();
      } else {
        void refreshSessions();
      }
    } catch (err) {
      showError(err);
    } finally {
      removing.current = false;
    }
  };

  const interruptRun = async () => {
    if (!sessionId) return;
    try {
      await interrupt(sessionId);
      setMessages((m) => {
        const closed = updateLastAgent(m, (r) => finishReply(r, "interrupted"));
        const last = closed.at(-1);
        return last?.role === "user"
          ? [...closed, { role: "agent", reply: { parts: [], status: "interrupted", forms: [] } }]
          : closed;
      });
      setBusy(false);
    } catch (err) {
      showError(err);
    }
  };

  const removeForm = (formId: string) =>
    setMessages((m) => updateLastAgent(m, (r) => ({ ...r, forms: r.forms.filter((f) => f.id !== formId) })));

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || !sessionId || busy || removing.current) return;
    const controller = new AbortController();
    abort.current = controller;
    setInput("");
    setError(null);
    setBusy(true);
    setFollowing(true);
    followingRef.current = true;
    setMessages((m) => [
      ...m,
      { role: "user", text },
      { role: "agent", reply: { parts: [], status: "streaming", forms: [], live: true } },
    ]);
    try {
      await sendMessage(sessionId, text, controller.signal, (event) =>
        setMessages((m) => updateLastAgent(m, (r) => applyEvent(r, event))),
      );
      setMessages((m) => updateLastAgent(m, (r) => finishReply(r, "failed")));
    } catch (err) {
      const stopped = controller.signal.aborted;
      if (!stopped) {
        showError(err);
        if (err instanceof HttpError) setInput(text);
      }
      setMessages((m) => updateLastAgent(m, (r) => finishReply(r, stopped ? "interrupted" : "failed")));
    } finally {
      abort.current = null;
      setBusy(false);
      void refreshSessions();
      refreshLater();
    }
  };

  if (!ready) {
    return (
      <main>
        <h1>bv-agent playground</h1>
        {error && <p role="alert">{error}</p>}
        <form onSubmit={login}>
          <label>
            admin-token
            <input value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <button type="submit" disabled={!token}>
            进入
          </button>
        </form>
      </main>
    );
  }

  const visible = messages.filter((m) => m.role === "user" || m.reply.parts.length > 0 || m.reply.forms.length > 0);
  const lastAgent = visible.map((m) => m.role).lastIndexOf("agent");
  const stranded = !busy && needsInterrupt(messages);

  const onScroll = (el: HTMLElement) => {
    const follow = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    followingRef.current = follow;
    setFollowing(follow);
  };

  const jumpToLatest = () => {
    followingRef.current = true;
    setFollowing(true);
    bottom.current?.scrollIntoView({ block: "end" });
  };

  return (
    <div className="app">
      <SessionList
        sessions={sessions}
        current={sessionId}
        busy={busy}
        cursor={sessionsCursor}
        onOpen={openSession}
        onDelete={removeSession}
        onMore={moreSessions}
      />
      <main>
        <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession} disabled={busy}>
          新建会话
        </button>
      </header>
      <section className="transcript" ref={transcript} onScroll={(e) => onScroll(e.currentTarget)}>
        {older && (
          <button onClick={loadEarlier} disabled={busy}>
            加载更早的消息
          </button>
        )}
        {visible.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="user">
              {m.text}
            </div>
          ) : (
            <div key={i} className="agent">
              <ReplyBody
                parts={m.reply.parts}
                live={m.reply.live === true && i === lastAgent}
                interrupted={m.reply.status === "interrupted"}
              />
              {STATUS_LABEL[m.reply.status] && <em>（{STATUS_LABEL[m.reply.status]}）</em>}
              {m.reply.forms.map((f) => (
                <FormCard key={f.id} form={f} sessionId={sessionId ?? ""} onDone={removeForm} onError={showError} />
              ))}
            </div>
          ),
        )}
        {stranded && (
          <p className="notice">
            该会话可能仍有未结束的 Run（例如刷新页面之前发起的），可以停止它后继续。
            <button onClick={interruptRun}>停止生成</button>
          </p>
        )}
        <div ref={bottom} />
      </section>
      {!following && (
        <button className="jump" onClick={jumpToLatest}>
          回到最新
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <form onSubmit={send}>
        <input value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} placeholder="输入消息" />
        {busy ? (
          <button type="button" onClick={() => abort.current?.abort()}>
            停止生成
          </button>
        ) : (
          <button type="submit" disabled={!input.trim()}>
            发送
          </button>
        )}
      </form>
    </main>
    </div>
  );
}
