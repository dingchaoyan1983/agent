import { useEffect, useRef, useState, type FormEvent } from "react";
import { createSession, HttpError, provisionWorkspace, sendMessage, setAdminToken } from "./api.ts";
import { FormCard } from "./FormCard.tsx";
import { applyEvent, finishReply, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) {
      abort.current?.abort();
      setReady(false);
    }
  };

  const bootstrap = async () => {
    try {
      await provisionWorkspace();
      setSessionId(await createSession());
      setMessages([]);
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
      setSessionId(await createSession());
      setMessages([]);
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
    setMessages((m) => [
      ...m,
      { role: "user", text },
      { role: "agent", reply: { text: "", status: "streaming", forms: [] } },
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

  return (
    <main>
      <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession} disabled={busy}>
          新建会话
        </button>
      </header>
      <section>
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="user">
              {m.text}
            </div>
          ) : (
            <div key={i} className="agent">
              {m.reply.text}
              {STATUS_LABEL[m.reply.status] && <em>（{STATUS_LABEL[m.reply.status]}）</em>}
              {m.reply.forms.map((f) => (
                <FormCard key={f.id} form={f} sessionId={sessionId ?? ""} onDone={removeForm} onError={showError} />
              ))}
            </div>
          ),
        )}
      </section>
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
