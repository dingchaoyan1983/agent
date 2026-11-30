import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { AttachmentPreview } from "./AttachmentPreview.tsx";
import { ACCEPT, LIMITS, checkAttachment, readAttachment, type OutgoingAttachment } from "./attachments.ts";
import { FormCard } from "./FormCard.tsx";
import {
  HttpError,
  addMcp,
  attachmentUrl,
  authorizeMcp,
  completeMcpAuth,
  deleteMcp,
  listMcp,
  mcpAuthStatus,
  setMcpDisabled,
  type McpStatus,
  type SessionSummary,
} from "./core/api.ts";
import { type ReplyStatus } from "./core/reply.ts";
import { needsInterrupt } from "./core/transcript.ts";
import { ReplyBody } from "./ReplyView.tsx";
import { SessionList } from "./SessionList.tsx";
import { setAdminToken } from "./setAdminToken.ts";
import { chat, useChat, useMessages } from "./useChat.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };
const MCP_STATUS: Record<string, string> = {
  connected: "已连接",
  needs_auth: "需授权",
  failed: "失败",
  idle: "未连接",
  pending: "连接中",
  disabled: "已停用",
};
const NEAR_BOTTOM_PX = 40;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const { sessions, sessionsCursor, sessionId } = useChat();
  const messages = useMessages(sessionId);
  const older = chat.getOlder(sessionId);

  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<OutgoingAttachment[]>([]);
  const [preview, setPreview] = useState<{ name: string; url: string; downloadUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [authAttempts, setAuthAttempts] = useState<Record<string, { attemptID: string; mode: "auto" | "code" }>>({});
  const [authCode, setAuthCode] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", url: "", oauth: true, auth_server_metadata_url: "" });
  const authTimers = useRef(new Map<string, number>());
  const [mcps, setMcps] = useState<McpStatus[]>([]);
  const [following, setFollowing] = useState(true);

  const followingRef = useRef(true);
  const transcript = useRef<HTMLElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) {
      chat.dispose();
      setReady(false);
    }
  };

  const refreshMcp = async () => {
    try {
      setMcps(await listMcp());
    } catch {
      // The MCP panel is optional; an unreachable status endpoint must not block the chat.
    }
  };

  const startAuth = async (name: string) => {
    // Open the window synchronously: the browser only allows it within a few seconds of the click,
    // and discovering a remote authorization server can take longer than that.
    const popup = window.open("about:blank", "_blank");
    if (popup) {
      popup.document.body.textContent = "正在连接授权服务器…";
      popup.opener = null;
    }
    try {
      const attempt = await authorizeMcp(name);
      setAuthAttempts((prev) => ({ ...prev, [name]: { attemptID: attempt.attemptID, mode: attempt.mode } }));
      if (popup) popup.location.href = attempt.url;
      else window.open(attempt.url, "_blank");
      const timer = window.setInterval(async () => {
        const state = await mcpAuthStatus(name, attempt.attemptID).catch(() => undefined);
        if (!state || state.status === "pending") return;
        window.clearInterval(timer);
        authTimers.current.delete(name);
        setAuthAttempts((prev) => {
          const next = { ...prev };
          delete next[name];
          return next;
        });
        void refreshMcp();
      }, 1500);
      authTimers.current.set(name, timer);
    } catch (err) {
      popup?.close();
      showError(err);
    }
  };

  const submitAuthCode = async (name: string) => {
    const attempt = authAttempts[name];
    if (!attempt) return;
    try {
      await completeMcpAuth(name, attempt.attemptID, authCode[name]);
      setAuthCode((prev) => ({ ...prev, [name]: "" }));
    } catch (err) {
      showError(err);
    }
  };

  const toggleMcp = async (name: string, disabled: boolean) => {
    try {
      await setMcpDisabled(name, disabled);
      void refreshMcp();
    } catch (err) {
      showError(err);
    }
  };

  const saveMcp = async () => {
    try {
      const { auth_server_metadata_url: metadataUrl, ...rest } = draft;
      const trimmed = metadataUrl.trim();
      await addMcp(draft.oauth && trimmed ? { ...rest, auth_server_metadata_url: trimmed } : rest);
      setAdding(false);
      setDraft({ name: "", url: "", oauth: true, auth_server_metadata_url: "" });
      void refreshMcp();
    } catch (err) {
      showError(err);
    }
  };

  const removeMcp = async (name: string) => {
    if (!window.confirm(`删除 MCP「${name}」？`)) return;
    try {
      await deleteMcp(name);
      void refreshMcp();
    } catch (err) {
      showError(err);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        await chat.bootstrap();
        setReady(true);
      } catch (err) {
        showError(err);
      }
    })();
  }, []);

  useEffect(() => {
    if (!ready) return;
    void refreshMcp();
  }, [ready]);

  useEffect(() => {
    const timers = authTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (following) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, following]);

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
    try {
      await chat.bootstrap();
      setReady(true);
    } catch (err) {
      showError(err);
    }
  };

  const runningHere = chat.isSessionBusy(sessionId);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if ((!text && pending.length === 0) || !sessionId || chat.isSessionSending(sessionId)) return;
    const attachments = pending;
    setInput("");
    setPending([]);
    setError(null);
    setFollowing(true);
    followingRef.current = true;
    try {
      const accepted = await chat.send(text, attachments);
      if (!accepted) {
        setInput(text);
        setPending(attachments);
      }
    } catch (err) {
      if (!chat.isCurrentSession(sessionId)) return;
      showError(err);
      if (err instanceof HttpError) {
        setInput(text);
        setPending(attachments);
      }
    } finally {
      void refreshMcp();
    }
  };

  const newSession = async () => {
    setError(null);
    try {
      await chat.newSession();
    } catch (err) {
      showError(err);
    }
  };

  const openSession = async (id: string) => {
    if (id === sessionId) return;
    setError(null);
    try {
      await chat.openSession(id);
    } catch (err) {
      showError(err);
    }
  };

  const removeSession = async (session: SessionSummary) => {
    if (!window.confirm(`删除会话「${session.title || "未命名"}」？`)) return;
    try {
      await chat.removeSession(session.id);
    } catch (err) {
      showError(err);
    }
  };

  const interruptRun = async () => {
    try {
      await chat.interrupt();
    } catch (err) {
      showError(err);
    }
  };

  const loadEarlier = async () => {
    try {
      await chat.loadEarlier();
    } catch (err) {
      showError(err);
    }
  };

  const moreSessions = async () => {
    try {
      await chat.moreSessions();
    } catch (err) {
      showError(err);
    }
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
  const stranded = !runningHere && needsInterrupt(messages);

  return (
    <div className="app">
      <SessionList
        sessions={sessions}
        current={sessionId}
        cursor={sessionsCursor}
        onOpen={openSession}
        onDelete={removeSession}
        onMore={moreSessions}
      >
        <section className="mcp" aria-label="MCP">
          {mcps.map((m) => (
            <span key={m.name} className={`mcp-item ${m.status}${m.disabled ? " disabled" : ""}`} title={m.url}>
              <i className="dot" />
              {m.name}
              <small>{MCP_STATUS[m.status] ?? m.status}</small>
              {m.oauth && !m.disabled && !m.authorized && (
                authAttempts[m.name]?.mode === "code" ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitAuthCode(m.name);
                    }}
                  >
                    <input
                      value={authCode[m.name] ?? ""}
                      onChange={(e) => setAuthCode((prev) => ({ ...prev, [m.name]: e.target.value }))}
                      placeholder="粘贴回调 URL 或 code"
                    />
                    <button type="submit">完成</button>
                  </form>
                ) : (
                  <button type="button" onClick={() => startAuth(m.name)}>
                    授权
                  </button>
                )
              )}
              {!m.configDisabled && (
                <button type="button" onClick={() => toggleMcp(m.name, !m.disabled)}>
                  {m.disabled ? "启用" : "停用"}
                </button>
              )}
              {m.personal && (
                <button type="button" onClick={() => removeMcp(m.name)}>
                  删除
                </button>
              )}
            </span>
          ))}
          {adding ? (
            <form
              className="mcp-add"
              onSubmit={(e) => {
                e.preventDefault();
                void saveMcp();
              }}
            >
              <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="name" />
              <input value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://…/mcp" />
              <label>
                <input
                  type="checkbox"
                  checked={draft.oauth}
                  onChange={(e) => setDraft({ ...draft, oauth: e.target.checked })}
                />
                OAuth
              </label>
              {draft.oauth && (
                <input
                  value={draft.auth_server_metadata_url}
                  onChange={(e) => setDraft({ ...draft, auth_server_metadata_url: e.target.value })}
                  placeholder="授权服务器元数据地址（可选）"
                />
              )}
              <button type="submit">保存</button>
              <button type="button" onClick={() => setAdding(false)}>
                取消
              </button>
            </form>
          ) : (
            <button type="button" onClick={() => setAdding(true)}>
              + 添加
            </button>
          )}
        </section>
      </SessionList>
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
              <ReplyBody parts={m.reply.parts} />
              {STATUS_LABEL[m.reply.status] && <em>（{STATUS_LABEL[m.reply.status]}）</em>}
              {m.reply.forms.map((f) => (
                <FormCard
                  key={f.id}
                  form={f}
                  onSubmit={(formId, answer) => chat.replyForm(formId, answer)}
                  onCancel={(formId) => chat.cancelForm(formId)}
                  onError={showError}
                />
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
