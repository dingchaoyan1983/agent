import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";
import {
  createSession,
  deleteSession,
  history,
  HttpError,
  interrupt,
  listSessions,
  provisionWorkspace,
  sendMessage,
  attachmentUrl,
  setAdminToken,
  type SessionSummary,
} from "./api.ts";
import { AttachmentPreview } from "./AttachmentPreview.tsx";
import { FormCard } from "./FormCard.tsx";
import { ACCEPT, LIMITS, checkAttachment, readAttachment, type OutgoingAttachment } from "./attachments.ts";
import { applyEvent, finishReply, latestSubagentIds, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";
import { ReplyBody } from "./ReplyView.tsx";
import { SessionList } from "./SessionList.tsx";
import { needsInterrupt } from "./transcript.ts";
import { createMessageStore } from "./messageStore.ts";
import type { StreamEvent } from "./sse.ts";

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
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<OutgoingAttachment[]>([]);
  const [preview, setPreview] = useState<{ name: string; url: string; downloadUrl: string } | null>(null);
  const [busySession, setBusySession] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsCursor, setSessionsCursor] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [statusLive, setStatusLive] = useState(false);
  const store = useRef(createMessageStore()).current;
  const aborts = useRef(new Map<string, AbortController>());
  const sessionRef = useRef<string | null>(null);
  const loadingOlder = useRef(false);
  const loadingMore = useRef(false);
  const refreshSeq = useRef(0);
  const sessionsRef = useRef<SessionSummary[]>([]);
  const sessionsCursorRef = useRef<string | null>(null);
  const removing = useRef(false);
  const refreshTimer = useRef<number | undefined>(undefined);
  const followingRef = useRef(true);
  const transcript = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const entry = useSyncExternalStore(store.subscribe, () => store.get(sessionId ?? ""));
  const messages = entry?.messages ?? [];
  const older = entry?.older ?? null;

  useEffect(() => {
    if (following) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, following]);

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) {
      for (const controller of aborts.current.values()) controller.abort();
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
          remember(saved);
          await loadSession(saved);
          setReady(true);
          void refreshSessions();
          return;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
          localStorage.removeItem(SESSION_KEY);
        }
      }
      const created = await createSession();
      remember(created);
      store.load(created, [], null);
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
    const controllers = aborts.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const source = new EventSource("/sessions/events");
    source.onmessage = (e) => {
      const event = JSON.parse(e.data) as StreamEvent;
      if (event.type === "session.running") {
        setRunning(new Set((event.data?.running as string[] | undefined) ?? []));
        setStatusLive(true);
        return;
      }
      const id = event.data?.sessionID as string | undefined;
      if (!id) return;
      const local = aborts.current.has(id);
      if (event.type === "session.execution.started") {
        setRunning((prev) => new Set(prev).add(id));
        // A background subagent can wake the Session after our send stream closed; that round needs its own reply.
        if (!local) store.apply(id, (m) => [
          ...m,
          { role: "agent", reply: { parts: [], status: "streaming", forms: [], live: true } },
        ]);
        return;
      }
      if (event.type.startsWith("session.execution.")) {
        setRunning((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
      // The send stream already applies its own events; only a round nobody is streaming lands here.
      if (!local) store.apply(id, (m) => updateLastAgent(m, (r) => applyEvent(r, event)));
    };
    return () => source.close();
  }, [ready]);

  const sessionRunning = sessionId !== null && running.has(sessionId);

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
    setError(null);
    try {
      const created = await createSession();
      remember(created);
      store.load(created, [], null);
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
      store.prepend(id, page.data, cursorAfter(page.data, PAGE, page.cursor.previous));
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
      setSessions((prev) => {
        const seen = new Set(page.data.map((s) => s.id));
        return [...page.data, ...prev.filter((s) => !seen.has(s.id))];
      });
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
    const page = await history(id, { limit: PAGE, order: "desc" });
    store.load(id, page.data, cursorAfter(page.data, PAGE, page.cursor.previous));
  };

  const openSession = async (id: string) => {
    if (id === sessionId) return;
    setError(null);
    remember(id);
    if (store.get(id)) return;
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
      store.clear(session.id);
      if (session.id === sessionId) {
        sessionRef.current = null;
        setSessionId(null);
        localStorage.removeItem(SESSION_KEY);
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
    aborts.current.get(sessionId)?.abort();
    try {
      await interrupt(sessionId);
      store.apply(sessionId, (m) => {
        const closed = updateLastAgent(m, (r) => finishReply(r, "interrupted"));
        const last = closed.at(-1);
        return last?.role === "user"
          ? [...closed, { role: "agent", reply: { parts: [], status: "interrupted", forms: [] } }]
          : closed;
      });
      setBusySession((cur) => (cur === sessionId ? null : cur));
    } catch (err) {
      showError(err);
    }
  };

  const removeForm = (formId: string) => {
    if (!sessionId) return;
    store.apply(sessionId, (m) => updateLastAgent(m, (r) => ({ ...r, forms: r.forms.filter((f) => f.id !== formId) })));
  };

    const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (pending.length + files.length > LIMITS.maxCount) return setError(`每条消息最多 ${LIMITS.maxCount} 个附件`);
    const problem = files.map((file) => checkAttachment(file)).find(Boolean);
    if (problem) return setError(problem);
    const read = await Promise.all(files.map((file) => readAttachment(file)));
    setPending((list) => [...list, ...read]);
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    const id = sessionId;
    if ((!text && pending.length === 0) || !id || busySession === id || removing.current) return;
    const controller = new AbortController();
    aborts.current.set(id, controller);
    const attachments = pending;
    setInput("");
    setPending([]);
    setError(null);
    setBusySession(id);
    setFollowing(true);
    followingRef.current = true;
    store.apply(id, (m) => [
      ...m,
      { role: "user", text, files: attachments.map((a) => ({ name: a.name })) },
      { role: "agent", reply: { parts: [], status: "streaming", forms: [], live: true } },
    ]);
    try {
      await sendMessage(id, { text, attachments }, controller.signal, (event) => {
        store.apply(id, (m) => updateLastAgent(m, (r) => applyEvent(r, event)));
      });
      store.apply(id, (m) => updateLastAgent(m, (r) => finishReply(r, "failed")));
    } catch (err) {
      const stopped = controller.signal.aborted;
      if (sessionRef.current === id && !stopped) {
        showError(err);
        if (err instanceof HttpError) {
          setInput(text);
          setPending(attachments);
        }
      }
      store.apply(id, (m) => updateLastAgent(m, (r) => finishReply(r, stopped ? "interrupted" : "failed")));
    } finally {
      aborts.current.delete(id);
      setBusySession((cur) => (cur === id ? null : cur));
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

  const busy = sessionId !== null && (aborts.current.has(sessionId) || busySession === sessionId);
  const runningHere = busy || sessionRunning;
  const visible = messages.filter((m) => m.role === "user" || m.reply.parts.length > 0 || m.reply.forms.length > 0);
  const lastAgent = visible.map((m) => m.role).lastIndexOf("agent");
  const liveSubagentIds = latestSubagentIds(messages);
  const stranded = !runningHere && needsInterrupt(messages);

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
        running={running}
        live={statusLive}
        cursor={sessionsCursor}
        onOpen={openSession}
        onDelete={removeSession}
        onMore={moreSessions}
      />
      <main>
        <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession}>新建会话</button>
      </header>
      <section className="transcript" ref={transcript} onScroll={(e) => onScroll(e.currentTarget)}>
        {older && (
          <button onClick={loadEarlier} disabled={runningHere}>
            加载更早的消息
          </button>
        )}
        {visible.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="user">
              {m.text}
              {m.files?.map((a, i) => (
                <span key={i} className="chip">
                  {m.id && sessionId ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setPreview({
                            name: a.name,
                            url: attachmentUrl(sessionId, m.id ?? "", i, true),
                            downloadUrl: attachmentUrl(sessionId, m.id ?? "", i),
                          })
                        }
                      >
                        📎 {a.name}
                      </button>{" "}
                      <a href={attachmentUrl(sessionId, m.id ?? "", i)} download={a.name}>
                        下载
                      </a>
                    </>
                  ) : (
                    <>📎 {a.name}</>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <div key={i} className="agent">
              <ReplyBody
                parts={m.reply.parts}
                running={running}
                liveSubagentIds={liveSubagentIds}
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
      {pending.length > 0 && (
        <ul className="pending">
          {pending.map((a, i) => (
            <li key={i}>
              {a.name}{" "}
              <button type="button" onClick={() => setPending((list) => list.filter((_, j) => j !== i))}>
                移除
              </button>
            </li>
          ))}
        </ul>
      )}
            {preview && <AttachmentPreview {...preview} onClose={() => setPreview(null)} />}
      <form onSubmit={send}>
                <label>
          添加附件
          <input type="file" multiple hidden accept={ACCEPT} onChange={pick} />
        </label>
        <input value={input} onChange={(e) => setInput(e.target.value)} disabled={runningHere} placeholder="输入消息" />
        {runningHere ? (
          <button type="button" onClick={interruptRun}>
            停止生成
          </button>
        ) : (
          <button type="submit" disabled={!input.trim() && pending.length === 0}>
            发送
          </button>
        )}
      </form>
    </main>
    </div>
  );
}
