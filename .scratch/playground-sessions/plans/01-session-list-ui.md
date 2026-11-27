# 01: playground 的会话列表与删除

**Goal:** 在 playground 里加入左侧会话列表：展示最新会话，支持切换、加载更多与删除；调用已经上线的 `GET /sessions` 与 `DELETE /sessions/:id`。

**Architecture:** `api.ts` 增加 `listSessions` 与 `deleteSession`；新增 `SessionList.tsx` 只负责渲染侧栏；`App.tsx` 持有 `sessions`、分页游标与切换/删除/刷新逻辑。切换会话复用现有的历史加载路径；删除当前会话后新建一个；每轮 Run 结束后刷新列表以拿到自动标题。

**Tech Stack:** React 19、TypeScript、Vite、Vitest。

**Spec:** 本轮 grill 的结论 Q1–Q6（全部按推荐）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 只在 playground 内改动；服务端与 `src/` 不动。
- 左侧固定侧栏（约 240px），当前会话高亮；不做移动端适配（Q1）。
- Run 进行中禁用切换会话，与"新建会话"一致（Q2）。
- 删除：每行"删除"按钮 + `window.confirm`；删除当前会话后新建一个；409 显示错误（Q3）。
- 列表只加载最新 20 条，提供"加载更多会话"；不做搜索与归档筛选（Q4）。
- 刷新时机：初始化、新建会话、删除之后、每次 Run 结束后（Q5）。
- 当前会话不在已加载的 20 条里时，接受侧栏没有高亮（Q6）。
- 不新增依赖；`pnpm` 命令通过 `npx --yes pnpm@12.23.0` 执行。
- `CONTEXT.md` 不改，不写 ADR。

**Checks:**

- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`
- `npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts`
- `npx --yes pnpm@12.23.0 test`

---

## Task 1: 列表与删除的 API 客户端

**Files:**

- Modify: `playground/src/api.ts`
- Modify: `playground/src/api.test.ts`

**Interfaces:**

- Produces:
  - `type SessionSummary = { id: string; title: string; createdAt: number; updatedAt: number; archived?: number }`
  - `type SessionPage = { data: SessionSummary[]; cursor: { previous?: string; next?: string } }`
  - `listSessions(query?: { limit?: number; cursor?: string }): Promise<SessionPage>`
  - `deleteSession(sessionId: string): Promise<void>`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的测试**

在 `playground/src/api.test.ts` 末尾追加，并把顶部导入改为包含 `deleteSession`、`listSessions`：

```ts
import { cancelForm, deleteSession, history, HttpError, interrupt, listSessions, readEvents, replyForm } from "./api.ts";
```

```ts
describe("listSessions", () => {
  it("requests the newest page and returns it unchanged", async () => {
    const calls: string[] = [];
    const page = { data: [{ id: "ses_1", title: "会话", createdAt: 1, updatedAt: 2 }], cursor: { previous: "p1" } };
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json(page);
    });

    expect(await listSessions({ limit: 20 })).toEqual(page);
    expect(calls).toEqual(["/sessions?limit=20"]);
  });

  it("passes the cursor for older sessions", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json({ data: [], cursor: {} });
    });

    await listSessions({ cursor: "p1", limit: 20 });
    expect(calls).toEqual(["/sessions?limit=20&cursor=p1"]);
  });

  it("surfaces the gateway error text", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "invalid cursor" }, { status: 400 }));
    await expect(listSessions()).rejects.toThrow("invalid cursor");
  });
});

describe("deleteSession", () => {
  it("sends DELETE and treats 204 as success", async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });

    await deleteSession("ses_1");
    expect(calls).toEqual([{ url: "/sessions/ses_1", method: "DELETE" }]);
  });

  it("explains a running session", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "session is busy" }, { status: 409 }));
    await expect(deleteSession("ses_1")).rejects.toThrow("当前会话正在回复中，请等待或停止");
  });

  it("explains a host failure", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "delete failed" }, { status: 502 }));
    await expect(deleteSession("ses_1")).rejects.toThrow("删除失败，请稍后重试");
  });
});
```

Expected: 未导出 `listSessions` / `deleteSession`，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts
```

Expected: 失败原因是未导出。

- [ ] **Step 3: 实现**

在 `playground/src/api.ts` 末尾追加：

```ts
export type SessionSummary = { id: string; title: string; createdAt: number; updatedAt: number; archived?: number };
export type SessionPage = { data: SessionSummary[]; cursor: { previous?: string; next?: string } };

export async function listSessions(query: { limit?: number; cursor?: string } = {}): Promise<SessionPage> {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  const suffix = params.size ? `?${params}` : "";
  const res = await fetch(`/sessions${suffix}`);
  if (!res.ok) throw await httpError(res);
  return res.json();
}

async function deleteError(res: Response): Promise<HttpError> {
  if (res.status === 401) return httpError(res);
  const body: FailureBody = await res.json().catch(() => ({}));
  if (res.status === 409) return new HttpError(409, failureMessage(409, body));
  if (res.status === 502) return new HttpError(502, "删除失败，请稍后重试");
  return new HttpError(res.status, body.error ?? `请求失败（${res.status}）`);
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}`, { method: "DELETE" });
  if (!res.ok) throw await deleteError(res);
}
```

Expected: 用例全部通过。

- [ ] **Step 4: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
```

Expected: 通过。

> 浏览器验证：fetch 包装由 Task 3 的冒烟覆盖，跳过。

---

## Task 2: 会话侧栏与切换/删除

**Files:**

- Create: `playground/src/SessionList.tsx`
- Modify: `playground/src/App.tsx`
- Modify: `playground/src/styles.css`

**Interfaces:**

- Consumes: `SessionSummary`、`listSessions`、`deleteSession`（Task 1）
- Produces: `SessionList` 组件；`App` 持有 `sessions`、`sessionsCursor`，提供 `openSession` / `removeSession` / `moreSessions` / `refreshSessions`

**Checks:**

- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground build`

- [ ] **Step 1: 新建 `SessionList.tsx`**

```tsx
import type { SessionSummary } from "./api.ts";

export function SessionList({
  sessions,
  current,
  busy,
  cursor,
  onOpen,
  onDelete,
  onMore,
}: {
  sessions: SessionSummary[];
  current: string | null;
  busy: boolean;
  cursor: string | null;
  onOpen: (id: string) => void;
  onDelete: (session: SessionSummary) => void;
  onMore: () => void;
}) {
  return (
    <aside className="sessions">
      <h2>会话</h2>
      <ul>
        {sessions.map((s) => (
          <li key={s.id} className={s.id === current ? "current" : undefined}>
            <button
              className="session"
              onClick={() => onOpen(s.id)}
              disabled={busy}
              aria-current={s.id === current ? "true" : undefined}
            >
              <span className="session-title">{s.title || "未命名"}</span>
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
```

Expected: 组件只做渲染，不直接调接口。

- [ ] **Step 2: 在 `App.tsx` 中接入**

导入改为：

```ts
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
import { SessionList } from "./SessionList.tsx";
```

常量与状态：

```ts
const SESSIONS_PAGE = 20;
```

```ts
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsCursor, setSessionsCursor] = useState<string | null>(null);
  const loadingMore = useRef(false);
```

在 `loadEarlier` 之后加入：

```ts
  const refreshSessions = async () => {
    try {
      const page = await listSessions({ limit: SESSIONS_PAGE });
      setSessions(page.data);
      setSessionsCursor(page.data.length === SESSIONS_PAGE ? page.cursor.previous ?? null : null);
    } catch (err) {
      showError(err);
    }
  };

  const moreSessions = async () => {
    if (!sessionsCursor || loadingMore.current) return;
    const cursor = sessionsCursor;
    loadingMore.current = true;
    try {
      const page = await listSessions({ cursor, limit: SESSIONS_PAGE });
      setSessions((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        return [...prev, ...page.data.filter((s) => !seen.has(s.id))];
      });
      setSessionsCursor(page.data.length === SESSIONS_PAGE ? page.cursor.previous ?? null : null);
    } catch (err) {
      showError(err);
    } finally {
      loadingMore.current = false;
    }
  };

  const loadSession = async (id: string) => {
    const page = await history(id, { limit: PAGE, order: "desc" });
    remember(id);
    raw.current = page.data;
    setMessages(toMessages(raw.current, true));
    setOlder(page.data.length === PAGE ? page.cursor.previous ?? null : null);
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
    if (!window.confirm(`删除会话「${session.title || "未命名"}」？`)) return;
    try {
      await deleteSession(session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      if (session.id === sessionId) await newSession();
      else void refreshSessions();
    } catch (err) {
      showError(err);
    }
  };
```

把 `bootstrap` 中恢复历史的 `try` 块替换为：

```ts
        try {
          await loadSession(saved);
          setReady(true);
          void refreshSessions();
          return;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
          localStorage.removeItem(SESSION_KEY);
        }
```

创建新会话的分支与 `newSession` 中增加：

```ts
      void refreshSessions();
```

`send` 的 `finally` 中增加：

```ts
      void refreshSessions();
```

把返回的 `<main>…</main>` 包成：

```tsx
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
        …原内容不动…
      </main>
    </div>
  );
```

Expected: 侧栏出现、切换加载历史、删除可用。

- [ ] **Step 3: 样式**

在 `playground/src/styles.css` 末尾追加：

```css
.app {
  display: flex;
  gap: 16px;
  max-width: 1000px;
  margin: 0 auto;
  font-family: system-ui, sans-serif;
}

.app main {
  flex: 1;
  min-width: 0;
  margin: 0;
}

.sessions {
  width: 240px;
  flex: none;
  max-height: 85vh;
  overflow-y: auto;
  border-right: 1px solid #ddd;
  padding-right: 8px;
}

.sessions h2 {
  font-size: 1rem;
}

.sessions ul {
  list-style: none;
  padding: 0;
  margin: 0;
}

.sessions li {
  display: flex;
  gap: 4px;
  align-items: stretch;
  margin-bottom: 4px;
}

.sessions li.current .session {
  font-weight: 600;
}

.sessions .session {
  flex: 1;
  min-width: 0;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sessions .session-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sessions small {
  color: #666;
}
```

Expected: 桌面布局下侧栏与聊天区并排。

- [ ] **Step 4: 类型检查与构建**

```bash
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
npx --yes pnpm@12.23.0 --filter bv-agent-playground build
```

Expected: 都通过。

> 浏览器验证：多步切换/删除流程在 Task 3 的冒烟中验证。

---

## Task 3: 全量检查与浏览器冒烟

**Files:**

- Modify: `.scratch/playground-sessions/plans/01-session-list-ui.md`（末尾追加"冒烟记录"）

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 test`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground build`
- `git diff --check`

- [ ] **Step 1: 运行全部自动检查**

```bash
npx --yes pnpm@12.23.0 typecheck
npx --yes pnpm@12.23.0 test
npx --yes pnpm@12.23.0 --filter bv-agent-playground build
git diff --check
```

Expected: 全部通过。

- [ ] **Step 2: 启动或确认网关与 playground**

网关需要新接口（已提交），playground 由 Vite 启动：

```powershell
$env:BACKEND_ME_URL="http://127.0.0.1:9100/me"; $env:PUBLIC_BASE_URL="http://localhost:4400"
$env:TOKEN_KEY="00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
$env:MODEL_PROVIDER="dmxapi"; $env:MODEL_ID="deepseek-v4.1-flash-1017"
$env:DATA_DIR="C:\Users\daneding\AppData\Local\Temp\opencode\bv-data2"
npx --yes pnpm@12.23.0 dev
```

另开终端：`npx --yes pnpm@12.23.0 playground`。

Expected: 网关 4400 与 playground 5173 均可用。

- [ ] **Step 3: 浏览器冒烟**

1. 打开 `http://localhost:5173`，必要时输入 token。
   Expected: 左侧出现"会话"列表；当前会话高亮；每行有标题与更新时间。
2. 点击另一个会话。
   Expected: 聊天区切换到该会话的历史，高亮随之移动。
3. 点击"新建会话"。
   Expected: 列表顶部出现"未命名"的新会话并高亮。
4. 发送"请只回复：列表测试"，等待结束。
   Expected: 回复正常；列表刷新，该会话的更新时间变化（标题可能因异步生成仍为"未命名"）。
5. 删除一个非当前会话，确认。
   Expected: 该行消失，当前会话不变。
6. 删除当前会话，确认。
   Expected: 自动新建并高亮一个"未命名"会话。
7. 发送一条较长的消息，在生成过程中删除当前会话并确认。
   Expected: 显示"当前会话正在回复中，请等待或停止"（409），会话保留。
8. 若有超过 20 个会话，点击"加载更多会话"。
   Expected: 追加更多行；没有更早的页时按钮消失。

把结果写入本文件末尾。

---

## 设计决策映射

| 决策 | 落地位置 |
| ---- | ---- |
| Q1 左侧固定侧栏 | Task 2 `SessionList` + `.app` / `.sessions` 样式 |
| Q2 运行中禁止切换 | Task 2 会话按钮 `disabled={busy}` |
| Q3 删除交互 | Task 2 `removeSession`：confirm、删当前后新建、409 显示错误 |
| Q4 最新 20 + 加载更多 | Task 2 `refreshSessions` / `moreSessions` |
| Q5 刷新时机 | 初始化、新建、删除、`send` 的 finally |
| Q6 不在首页的当前会话不高亮 | 不额外处理 |

## 假设与未决问题

- **假设 1：** 自动标题由 SDK 异步生成，Run 结束后立刻刷新可能仍是"未命名"；下次刷新会更新。
- **假设 2：** 运行中只禁用切换与"加载更多"，删除按钮仍可点，由服务端返回 409。
- **假设 3：** 只在桌面宽度使用，不做窄屏折叠。
- **未决问题：** 无。

---

请审阅本计划。确认后回复"批准"，我再进入执行阶段。

---

## 冒烟记录

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 1 侧栏渲染与高亮 | 通过 | 会话标题、更新时间、当前项高亮均正确 |
| 2 切换会话 | 通过 | 点击 "Weekend trip to Hangzhou" 后聊天区加载其历史，高亮移动 |
| 3 新建会话 | 通过 | 列表顶部出现"未命名"并高亮 |
| 4 发送与刷新 | 通过 | "请只回复：列表测试"正常回复；列表时间刷新 |
| 5 删除非当前会话 | 通过 | 行消失，当前会话不变 |
| 6 删除当前会话 | 通过 | 自动新建并高亮一个"未命名"会话（行数净变化为 0） |
| 7 运行中删除 | 通过 | 显示"当前会话正在回复中，请等待或停止"，会话保留 |
| 8 加载更多 | 未触发 | 当前数据目录只有 8 个会话，少于 20；按钮未出现 |

**观察：**

- 步骤 4 的新会话在 Run 成功后仍显示"未命名"；自动标题是 SDK 异步生成的，可能失败或延迟，界面按设计兜底。
- 冒烟用 `window.confirm = () => true` 自动确认，系统确认框的文案没有逐步核对。

**审查后的修正与复验：**

- 切换会话增加请求序号，快速连点不会再用旧响应覆盖当前会话。
- 刷新列表增加序号保护；删除后刷新按已加载条数取回，不把"加载更多"的结果折叠掉。
- 删除当前会话时先清空本地会话状态再新建；新建失败也不会继续指向已删除的会话。
- 删除请求进行中禁止发送。
- Run 结束后立即刷新，并在 2.5 秒后再刷新一次；复验中标题从"未命名"变为"标题检查"。
- 删除当前会话复验：自动新建"未命名"会话，无错误提示。
- 侧栏加 `aria-label`，当前项使用 `aria-current="page"`。
- 复审补充：新建会话也递增请求序号；延迟刷新读取最新的列表长度（ref），避免折叠"加载更多"；"加载更多"递增刷新序号；删除增加重入保护；短页刷新时保留已有游标，避免提前隐藏"加载更多"。
