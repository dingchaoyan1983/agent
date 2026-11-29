import type { SessionSummary } from "./core/api.ts";

export function SessionList({
  sessions,
  current,
  busy,
  running,
  live,
  cursor,
  onOpen,
  onDelete,
  onMore,
}: {
  sessions: SessionSummary[];
  current: string | null;
  busy: boolean;
  running: Set<string>;
  live: boolean;
  cursor: string | null;
  onOpen: (id: string) => void;
  onDelete: (session: SessionSummary) => void;
  onMore: () => void;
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
                {(running.has(s.id) || (!live && s.running)) && <span className="spinner" aria-label="运行中" />}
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
        <button onClick={onMore} disabled={busy}>
          加载更多会话
        </button>
      )}
    </aside>
  );
}
