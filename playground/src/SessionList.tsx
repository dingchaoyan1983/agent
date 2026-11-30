import type { ReactNode } from "react";
import type { SessionSummary } from "./core/api.ts";
import { chat } from "./useChat.ts";

export function SessionList({
  sessions,
  current,
  cursor,
  onOpen,
  onDelete,
  onMore,
  children,
}: {
  sessions: SessionSummary[];
  current: string | null;
  cursor: string | null;
  onOpen: (id: string) => void;
  onDelete: (session: SessionSummary) => void;
  onMore: () => void;
  children?: ReactNode;
}) {
  return (
    <aside className="sessions" aria-label="会话列表">
      <h2>会话</h2>
      <ul>
        {sessions.map((s) => (
          <li key={s.id} className={s.id === current ? "current" : undefined}>
            <button
              className="session"
              onClick={() => onOpen(s.id)}
              aria-current={s.id === current ? "page" : undefined}
            >
              <span className="session-title">
                {chat.isSessionRunning(s) && <span className="spinner" aria-label="运行中" />}
                {s.title || "未命名"}
              </span>
              <small>{new Date(s.updatedAt).toLocaleString()}</small>
            </button>
            <button className="delete" onClick={() => onDelete(s)} aria-label={`删除会话 ${s.title || "未命名"}`}>
              删除
            </button>
          </li>
        ))}
      </ul>
      {cursor && (
        <button onClick={onMore} disabled={chat.isSessionSending(current)}>
          加载更多会话
        </button>
      )}
      {children}
    </aside>
  );
}
