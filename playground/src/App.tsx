import { useEffect, useRef, useState, type FormEvent } from "react";
import { createSession, history, HttpError, interrupt, provisionWorkspace, sendMessage, setAdminToken } from "./api.ts";
import { FormCard } from "./FormCard.tsx";
import { applyEvent, finishReply, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";
import { ReplyBody } from "./ReplyView.tsx";
import { mergeOlder, needsInterrupt, toMessages } from "./transcript.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };
// shortcut: one key per browser; a second user on the same browser overwrites it and falls back to a new Session.
const SESSION_KEY = "bv-agent.playground.session";
const PAGE = 200;
const NEAR_BOTTOM_PX = 40;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const raw = useRef<unknown[]>([]);
  const sessionRef = useRef<string | null>(null);
  const loadingOlder = useRef(false);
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
          const page = await history(saved, { limit: PAGE, order: "desc" });
          remember(saved);
          raw.current = page.data;
          setMessages(toMessages(raw.current, true));
          setOlder(page.data.length === PAGE ? page.cursor.previous ?? null : null);
          setReady(true);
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
    } catch (err) {
      showError(err);
    }
  };

  useEffect(() => {
    void bootstrap();
  }, []);

  const login = async (e: FormEvent) => {
    e.preventDefault();
    setAdminToken(token);
    setError(null);
    await bootstrap();
  };

  const newSession = async () => {
    setError(null);
    try {
      remember(await createSession());
      raw.current = [];
      setMessages([]);
      setOlder(null);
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
      setOlder(page.data.length === PAGE ? page.cursor.previous ?? null : null);
    } catch (err) {
      showError(err);
    } finally {
      loadingOlder.current = false;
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
    if (!text || !sessionId || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    setInput("");
    setError(null);
    setBusy(true);
    setFollowing(true);
    setMessages((m) => [
      ...m,
      { role: "user", text },
      { role: "agent", reply: { parts: [], status: "streaming", forms: [] } },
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
  const stranded = !busy && needsInterrupt(messages);

  const onScroll = (el: HTMLElement) => {
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX);
  };

  const jumpToLatest = () => {
    setFollowing(true);
    bottom.current?.scrollIntoView({ block: "end" });
  };

  return (
    <main>
      <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession} disabled={busy}>
          新建会话
        </button>
      </header>
      <section className="transcript" onScroll={(e) => onScroll(e.currentTarget)}>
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
              <ReplyBody parts={m.reply.parts} />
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
  );
}
