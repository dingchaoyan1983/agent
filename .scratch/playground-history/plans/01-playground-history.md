# 01: 读取会话的历史

**Goal:** 让 playground 在打开页面或刷新后读取当前 Session 的历史消息并渲染，同时让用户可以中断恢复时遗留的 Run。

**Architecture:** Host 适配层新增 `messages.list`，把 OpenCode SDK 的 `{ data, cursor }` 原样透传；`sessions` 模块新增 `history` 与 `interrupt` 两个操作，`history` 复用 `store.sessionOwner` 校验归属；`app.ts` 新增 `GET /sessions/:id/messages` 与 `POST /sessions/:id/interrupt`。playground 侧新增 `transcript` 纯函数，把消息映射为界面使用的 `Message[]`；`App` 在挂载时读取 `localStorage` 中的 `sessionId`，存在则恢复历史，否则新建会话。

**Tech Stack:** Koa、OpenCode SDK、TypeScript、Vitest、Vite + React。

**Spec:** 本轮 grill 的结论 Q1–Q9（全部按推荐确认）。没有独立 spec 文件。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 范围：只读取当前 Session 的历史（Q1），不做会话列表与切换。
- 网关暴露 `GET /sessions/:id/messages`，`Host.messages.list` 返回 `{ data, cursor }` 原样透传（Q2）。归属校验复用 `store.sessionOwner`。
- 分页：最近一页 `limit=200`、`order=desc`；需要时用 `cursor.previous` 加载更早消息，不自动加载全部（Q3）。
- 渲染：`user.text` 为用户消息；`assistant.content` 中 `type === "text"` 的内容块按顺序拼接为 agent 回复；`reasoning`、`tool` 不显示；`idle.outcome` 为 `failed` / `interrupted` 时在对应回复后显示"（失败）"/"（已停止）"；其它消息类型不显示（Q4）。
- 恢复：`sessionId` 存 `localStorage`。打开页面时，若该会话仍属于当前用户则恢复，否则新建（Q5）。
- 术语：`CONTEXT.md` 已新增"消息"（Q6），界面沿用。
- 遗留 Run：恢复后若最后一条是用户消息或仍在 streaming 的回复（之后没有 `idle`），显示"停止生成"按钮，调用 `POST /sessions/:id/interrupt`（Q7）。
- 空回复：既没有可见文本、也没有待答 Form 的 agent 消息不渲染；实时与历史共用同一规则（Q8）。
- 衔接：历史只在页面加载与"加载更早"时拉取，Run 结束后不重新拉取（Q9）。
- 目录结构与命名沿用现有 playground：纯逻辑放 `form.ts` / `reply.ts` / `transcript.ts`，fetch 包装放 `api.ts`。
- 不新增依赖。
- `pnpm` 命令一律通过 `npx --yes pnpm@12.23.0` 执行（`node_modules` 由 pnpm 12.23.0 安装）。

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`
- `npx --yes pnpm@12.23.0 vitest run <聚焦的测试文件>`
- `npx --yes pnpm@12.23.0 test`（全量）

---

## Task 1: Host 适配层与假 Host

**Files:**

- Modify: `src/host.ts`
- Modify: `test/helpers/fake-host.ts`
- Test: `src/host.test.ts`

**Interfaces:**

- Consumes: `Sdk`（`@opencode/sdk` 实例），SDK 的 `message.list({ sessionID, limit, order, cursor, type })` 返回 `{ data, cursor: { previous?, next? } }`
- Produces:
  - `type MessagePage = { data: unknown[]; cursor: { previous?: string; next?: string } }`
  - `type MessageQuery = { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: string }`
  - `Host.messages.list(input: { sessionId: string } & MessageQuery): Promise<MessagePage>`
  - `Host.sessions.interrupt(sessionId: string): Promise<void>`（已存在，不变）

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 vitest run src/host.test.ts`

- [ ] **Step 1: 写失败的适配层测试**

在 `src/host.test.ts` 末尾追加（该文件已有 `adaptSdk` 相关用例，保持相同的 stub 风格）：

```ts
describe("messages.list", () => {
  it("forwards the query to the SDK and returns its page unchanged", async () => {
    const calls: unknown[] = [];
    const page = { data: [{ type: "user" }], cursor: { previous: "p1" } };
    const sdk = {
      message: {
        list: async (input: unknown) => {
          calls.push(input);
          return page;
        },
      },
    };
    const host = adaptSdk(sdk as any);
    expect(await host.messages.list({ sessionId: "ses_1", limit: 200, order: "desc" })).toBe(page);
    expect(calls).toEqual([{ sessionID: "ses_1", limit: 200, order: "desc", cursor: undefined, type: undefined }]);
  });

  it("passes a cursor through for older pages", async () => {
    const calls: unknown[] = [];
    const sdk = { message: { list: async (input: unknown) => void calls.push(input) } };
    await adaptSdk(sdk as any).messages.list({ sessionId: "ses_1", cursor: "p1" });
    expect(calls).toEqual([{ sessionID: "ses_1", limit: undefined, order: undefined, cursor: "p1", type: undefined }]);
  });
});
```

Expected: `host.messages` 不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/host.test.ts
```

Expected: 失败原因是 `host.messages` 为 `undefined`。

- [ ] **Step 3: 在 `src/host.ts` 中增加类型与适配**

在 `HostEvent` 定义旁新增：

```ts
export type MessagePage = { data: unknown[]; cursor: { previous?: string; next?: string } };
export type MessageQuery = { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: string };
```

在 `Host` 类型中新增（放在 `sessions` 之后）：

```ts
  messages: {
    list(input: { sessionId: string } & MessageQuery): Promise<MessagePage>;
  };
```

在 `adaptSdk` 返回的对象中新增（放在 `sessions` 之后，与其它命名空间并列）：

```ts
    messages: {
      list: ({ sessionId, ...query }) =>
        sdk.message.list({
          sessionID: sessionId,
          limit: query.limit,
          order: query.order,
          cursor: query.cursor,
          type: query.type,
        }) as Promise<MessagePage>,
    },
```

Expected: `pnpm typecheck` 通过。

- [ ] **Step 4: 扩展假 Host**

在 `test/helpers/fake-host.ts` 的 `FakeHostOptions` 中增加：

```ts
  messages?: unknown[];
```

在 `log` 中增加：

```ts
    messageQueries: [] as unknown[],
```

在 `host.messages` 中增加：

```ts
    messages: {
      list: async (input) => {
        log.messageQueries.push(input);
        return { data: options.messages ?? [], cursor: {} };
      },
    },
```

Expected: 现有使用假 Host 的测试仍然通过。

- [ ] **Step 5: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/host.test.ts src/sessions.test.ts src/app.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 全部通过。

> 浏览器验证：纯适配层，单元测试已覆盖，跳过。

---

## Task 2: 会话历史与中断的网关接口

**Files:**

- Modify: `src/sessions.ts`
- Modify: `src/app.ts`
- Modify: `src/sessions.test.ts`
- Modify: `src/app.test.ts`
- Modify: `test/helpers/e2e-app.ts`（仅当类型检查要求补上 `messages` 依赖时）

**Interfaces:**

- Consumes: `Host.messages.list`、`Host.sessions.interrupt`（Task 1）；`Store.sessionOwner`
- Produces:
  - `Sessions.history(userId: string, sessionId: string, query: MessageQuery): Promise<{ kind: "not-found" } | { kind: "ok"; page: MessagePage }>`
  - `Sessions.interrupt(userId: string, sessionId: string): Promise<{ kind: "not-found" } | { kind: "interrupted" }>`
  - `GET /sessions/:id/messages?cursor=&limit=&order=`
  - `POST /sessions/:id/interrupt`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/sessions.test.ts src/app.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 写失败的行为测试**

在 `src/sessions.test.ts` 末尾追加：

```ts
describe("history", () => {
  const setup = () => {
    const page = { data: [{ type: "user" }], cursor: { previous: "p1" } };
    const queries: unknown[] = [];
    const interrupts: string[] = [];
    const sessions = createSessions({
      host: {
        events: async function* () {},
        sessions: { create: async () => ({ id: "ses_1" }), prompt: async () => {}, interrupt: async (id) => void interrupts.push(id) },
        messages: { list: async (q) => void queries.push(q) ?? page },
      } as any,
      store: { sessionOwner: (id) => (id === "ses_1" ? "alice" : undefined), saveSession: () => {} },
      mcp: { prepare: async () => ({ kind: "ready" }) } as any,
      forms: { observe: () => {}, clear: () => {} } as any,
      model: { providerID: "p", id: "m" },
      directoryOf: () => "/ws/alice",
    });
    return { sessions, page, queries, interrupts };
  };

  it("returns the page for the owning user and forwards the query", async () => {
    const { sessions, page, queries } = setup();
    expect(await sessions.history("alice", "ses_1", { limit: 200, order: "desc" })).toEqual({ kind: "ok", page });
    expect(queries).toEqual([{ sessionId: "ses_1", limit: 200, order: "desc" }]);
  });

  it("rejects another user's session without touching the host", async () => {
    const { sessions, queries } = setup();
    expect(await sessions.history("bob", "ses_1", {})).toEqual({ kind: "not-found" });
    expect(queries).toEqual([]);
  });
});

describe("interrupt", () => {
  it("forwards an interrupt for the owner and rejects other users", async () => {
    const interrupts: string[] = [];
    const sessions = createSessions({
      host: {
        events: async function* () {},
        sessions: { create: async () => ({ id: "ses_1" }), prompt: async () => {}, interrupt: async (id) => void interrupts.push(id) },
        messages: { list: async () => ({ data: [], cursor: {} }) },
      } as any,
      store: { sessionOwner: (id) => (id === "ses_1" ? "alice" : undefined), saveSession: () => {} },
      mcp: { prepare: async () => ({ kind: "ready" }) } as any,
      forms: { observe: () => {}, clear: () => {} } as any,
      model: { providerID: "p", id: "m" },
      directoryOf: () => "/ws/alice",
    });
    expect(await sessions.interrupt("bob", "ses_1")).toEqual({ kind: "not-found" });
    expect(interrupts).toEqual([]);
    expect(await sessions.interrupt("alice", "ses_1")).toEqual({ kind: "interrupted" });
    expect(interrupts).toEqual(["ses_1"]);
  });
});
```

在 `src/app.test.ts` 的 `sessionsStub` 中补上两个方法：

```ts
  history: async () => ({ kind: "ok", page: { data: [{ type: "user", text: "hi" }], cursor: {} } }),
  interrupt: async () => ({ kind: "interrupted" }),
```

并在文件末尾追加路由用例：

```ts
describe("history and interrupt routes", () => {
  it("returns the message page for the session owner", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/messages?limit=200&order=desc`, {
        headers: { cookie: "admin-token=good" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [{ type: "user", text: "hi" }], cursor: {} });
    });
  });

  it("maps a missing session to 404", async () => {
    const sessions = sessionsStub({ history: async () => ({ kind: "not-found" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_x/messages`, { headers: { cookie: "admin-token=good" } });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not found" });
    });
  });

  it("interrupts the session and returns 204", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({ interrupt: async (...args: unknown[]) => (calls.push(args), { kind: "interrupted" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/interrupt`, { method: "POST", headers: { cookie: "admin-token=good" } });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1"]]);
    });
  });

  it("maps interrupting a missing session to 404", async () => {
    const sessions = sessionsStub({ interrupt: async () => ({ kind: "not-found" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_x/interrupt`, { method: "POST", headers: { cookie: "admin-token=good" } });
      expect(res.status).toBe(404);
    });
  });
});
```

Expected: 路由与 `sessions.history` / `sessions.interrupt` 尚不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/sessions.test.ts src/app.test.ts
```

Expected: `history is not a function` / 路由 404。

- [ ] **Step 3: 在 `src/sessions.ts` 中实现**

在 `createSessions` 的 `deps` 类型中，把 `host` 改为：

```ts
  host: Pick<Host, "events" | "sessions" | "messages">;
```

在文件末尾的 `return` 对象中、`send` 之后新增：

```ts
    async history(userId: string, sessionId: string, query: MessageQuery) {
      if (deps.store.sessionOwner(sessionId) !== userId) return { kind: "not-found" as const };
      const page = await deps.host.messages.list({ sessionId, ...query });
      return { kind: "ok" as const, page };
    },

    async interrupt(userId: string, sessionId: string) {
      if (deps.store.sessionOwner(sessionId) !== userId) return { kind: "not-found" as const };
      await deps.host.sessions.interrupt(sessionId);
      return { kind: "interrupted" as const };
    },
```

同时把文件顶部的类型导入改为：

```ts
import type { Host, HostEvent, MessageQuery } from "./host.ts";
```

Expected: `pnpm typecheck` 通过（`fake-host` 已在 Task 1 补上 `messages`）。

- [ ] **Step 4: 在 `src/app.ts` 中增加路由**

在 `createApp` 的 `deps.sessions` 类型中追加：

```ts
    history(
      userId: string,
      sessionId: string,
      query: { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: string },
    ): Promise<{ kind: "not-found" } | { kind: "ok"; page: unknown }>;
    interrupt(userId: string, sessionId: string): Promise<{ kind: "not-found" } | { kind: "interrupted" }>;
```

在表单路由之后新增：

```ts
  router.get("/sessions/:id/messages", auth, async (ctx) => {
    const limit = Number(ctx.query.limit);
    const order = ctx.query.order === "asc" || ctx.query.order === "desc" ? ctx.query.order : undefined;
    const result = await deps.sessions.history(ctx.state.userId, ctx.params.id, {
      limit: Number.isInteger(limit) && limit > 0 ? limit : undefined,
      order,
      cursor: typeof ctx.query.cursor === "string" ? ctx.query.cursor : undefined,
    });
    if (result.kind === "not-found") {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    ctx.body = result.page;
  });

  router.post("/sessions/:id/interrupt", auth, async (ctx) => {
    const result = await deps.sessions.interrupt(ctx.state.userId, ctx.params.id);
    if (result.kind === "not-found") {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    ctx.status = 204;
  });
```

Expected: 新用例全部通过。

- [ ] **Step 5: 运行聚焦测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/sessions.test.ts src/app.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 全部通过。若 `test/helpers/e2e-app.ts` 因 `Host` 类型新增 `messages` 而报错，在它的 stub 中补一行 `messages: { list: async () => ({ data: [], cursor: {} }) }`。

> 浏览器验证：接口行为由路由单测覆盖；端到端在 Task 5 的冒烟中验证。

---

## Task 3: playground 的历史与中断 API

**Files:**

- Modify: `playground/src/api.ts`
- Modify: `playground/src/api.test.ts`

**Interfaces:**

- Consumes: `GET /sessions/:id/messages`、`POST /sessions/:id/interrupt`（Task 2）
- Produces:
  - `type HistoryPage = { data: unknown[]; cursor: { previous?: string; next?: string } }`
  - `history(sessionId: string, query?: { cursor?: string; limit?: number; order?: "asc" | "desc" }): Promise<HistoryPage>`
  - `interrupt(sessionId: string): Promise<void>`（会话不存在时视为成功，便于恢复流程降级）

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的测试**

在 `playground/src/api.test.ts` 末尾追加：

```ts
describe("history", () => {
  it("requests the newest page and returns it unchanged", async () => {
    const calls: string[] = [];
    const page = { data: [{ type: "user", text: "hi" }], cursor: { previous: "p1" } };
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json(page);
    });

    expect(await history("ses_1", { limit: 200, order: "desc" })).toEqual(page);
    expect(calls).toEqual(["/sessions/ses_1/messages?limit=200&order=desc"]);
  });

  it("passes the cursor for older pages", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return Response.json({ data: [], cursor: {} });
    });

    await history("ses_1", { cursor: "p1" });
    expect(calls).toEqual(["/sessions/ses_1/messages?cursor=p1"]);
  });

  it("surfaces the gateway error text", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "not found" }, { status: 404 }));
    await expect(history("ses_x")).rejects.toThrow("会话不存在，请新建会话");
  });
});

describe("interrupt", () => {
  it("posts to the interrupt endpoint", async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });

    await interrupt("ses_1");
    expect(calls).toEqual([{ url: "/sessions/ses_1/interrupt", method: "POST" }]);
  });

  it("treats a missing session as already stopped", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "not found" }, { status: 404 }));
    await expect(interrupt("ses_x")).resolves.toBeUndefined();
  });
});
```

并把文件顶部的导入改为：

```ts
import { cancelForm, history, HttpError, interrupt, readEvents, replyForm } from "./api.ts";
```

Expected: `history` / `interrupt` 尚不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts
```

Expected: 失败原因是未导出 `history` / `interrupt`。

- [ ] **Step 3: 实现**

在 `playground/src/api.ts` 末尾追加：

```ts
export type HistoryPage = { data: unknown[]; cursor: { previous?: string; next?: string } };

export async function history(
  sessionId: string,
  query: { cursor?: string; limit?: number; order?: "asc" | "desc" } = {},
): Promise<HistoryPage> {
  const params = new URLSearchParams();
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.order) params.set("order", query.order);
  const suffix = params.size ? `?${params}` : "";
  const res = await fetch(`/sessions/${sessionId}/messages${suffix}`);
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function interrupt(sessionId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/interrupt`, { method: "POST" });
  if (res.status === 404) return;
  if (!res.ok) throw await httpError(res);
}
```

Expected: 用例全部通过。

- [ ] **Step 4: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/api.test.ts
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
```

Expected: 全部通过。

> 浏览器验证：fetch 包装由 Task 5 的冒烟覆盖，跳过。

---

## Task 4: 历史渲染纯函数

**Files:**

- Create: `playground/src/transcript.ts`
- Create: `playground/src/transcript.test.ts`

**Interfaces:**

- Consumes: `Message`、`Reply`、`ReplyStatus`（`./reply.ts`）
- Produces:
  - `type RawMessage = { type: string; text?: string; content?: { type: string; text?: string }[]; outcome?: string; [key: string]: unknown }`
  - `toMessages(raw: unknown[], newestFirst = false): Message[]`
  - `needsInterrupt(messages: Message[]): boolean`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run playground/src/transcript.test.ts`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的行为测试**

`playground/src/transcript.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { needsInterrupt, toMessages } from "./transcript.ts";

describe("toMessages", () => {
  it("maps user text and the assistant's text parts into bubbles", () => {
    const raw = [
      { type: "user", text: "你好" },
      { type: "assistant", content: [{ type: "text", text: "你" }, { type: "text", text: "好" }] },
      { type: "idle", outcome: "succeeded" },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "你好" },
      { role: "agent", reply: { text: "你好", status: "succeeded", forms: [] } },
    ]);
  });

  it.each(["failed", "interrupted"])("applies the idle outcome %s to the last reply", (outcome) => {
    const raw = [{ type: "user", text: "hi" }, { type: "assistant", content: [{ type: "text", text: "x" }] }, { type: "idle", outcome }];
    expect(toMessages(raw).at(-1)).toEqual({ role: "agent", reply: { text: "x", status: outcome, forms: [] } });
  });

  it("ignores tool and reasoning parts, and skips a reply with no visible text", () => {
    const raw = [
      { type: "user", text: "hi" },
      { type: "assistant", content: [{ type: "tool", name: "question" }, { type: "reasoning", text: "想" }] },
      { type: "idle", outcome: "succeeded" },
      { type: "system", text: "模型切换" },
      { type: "user", text: "再来" },
      { type: "assistant", content: [{ type: "text", text: "好" }] },
    ];
    expect(toMessages(raw)).toEqual([
      { role: "user", text: "hi" },
      { role: "user", text: "再来" },
      { role: "agent", reply: { text: "好", status: "streaming", forms: [] } },
    ]);
  });

  it("leaves a reply without an idle in the streaming state", () => {
    expect(toMessages([{ type: "user", text: "hi" }, { type: "assistant", content: [{ type: "text", text: "半" }] }]).at(-1)).toEqual({
      role: "agent",
      reply: { text: "半", status: "streaming", forms: [] },
    });
  });

  it("accepts the API's newest-first page and returns oldest-first messages", () => {
    const newestFirst = [
      { type: "idle", outcome: "succeeded" },
      { type: "assistant", content: [{ type: "text", text: "你好" }] },
      { type: "user", text: "你好" },
    ];
    expect(toMessages(newestFirst, true)).toEqual([
      { role: "user", text: "你好" },
      { role: "agent", reply: { text: "你好", status: "succeeded", forms: [] } },
    ]);
  });
});

describe("needsInterrupt", () => {
  it("is true for a streaming reply or a trailing user message", () => {
    expect(needsInterrupt([{ role: "agent", reply: { text: "a", status: "streaming", forms: [] } }])).toBe(true);
    expect(needsInterrupt([{ role: "user", text: "hi" }])).toBe(true);
  });

  it("is false for a finished reply or an empty transcript", () => {
    expect(needsInterrupt([{ role: "agent", reply: { text: "a", status: "succeeded", forms: [] } }])).toBe(false);
    expect(needsInterrupt([])).toBe(false);
  });
});
```

Expected: `./transcript.ts` 不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/transcript.test.ts
```

Expected: 失败原因是模块缺失。

- [ ] **Step 3: 写最小实现**

`playground/src/transcript.ts`：

```ts
import type { Message, Reply, ReplyStatus } from "./reply.ts";

export type RawMessage = {
  type: string;
  text?: string;
  outcome?: string;
  content?: { type: string; text?: string }[];
  [key: string]: unknown;
};

const OUTCOMES: Partial<Record<string, ReplyStatus>> = { succeeded: "succeeded", failed: "failed", interrupted: "interrupted" };

export function toMessages(raw: unknown[], newestFirst = false): Message[] {
  const messages: Message[] = [];
  let open: Reply | null = null;
  const push = (reply: Reply) => {
    if (reply.text === "" && reply.forms.length === 0) return;
    messages.push({ role: "agent", reply });
  };
  const close = () => {
    if (open) push(open);
    open = null;
  };

  const ordered = newestFirst ? [...raw].reverse() : raw;
  for (const item of ordered) {
    const message = item as RawMessage;
    if (message.type === "user" && typeof message.text === "string") {
      close();
      messages.push({ role: "user", text: message.text });
      continue;
    }
    if (message.type === "assistant") {
      close();
      open = { text: (message.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "").join(""), status: "streaming", forms: [] };
      continue;
    }
    if (message.type === "idle" && open) {
      open = { ...open, status: OUTCOMES[message.outcome ?? ""] ?? "streaming" };
      close();
    }
  }
  close();
  return messages;
}

export function needsInterrupt(messages: Message[]): boolean {
  const last = messages.at(-1);
  if (!last) return false;
  return last.role === "user" || last.reply.status === "streaming";
}
```

Expected: 用例全部通过。

- [ ] **Step 4: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run playground/src/transcript.test.ts
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
```

Expected: 全部通过。

> 浏览器验证：纯函数，单元测试已覆盖，跳过。

---

## Task 5: 恢复会话、历史渲染与遗留 Run 的中断

**Files:**

- Modify: `playground/src/App.tsx`（整文件替换）
- Modify: `playground/src/styles.css`

**Interfaces:**

- Consumes:
  - `history`、`interrupt`、`HistoryPage`、`HttpError`、`createSession`、`provisionWorkspace`、`sendMessage`、`setAdminToken`（`./api.ts`）
  - `toMessages`、`needsInterrupt`（`./transcript.ts`）
  - `applyEvent`、`finishReply`、`updateLastAgent`、`Message`、`ReplyStatus`（`./reply.ts`）
  - `FormCard`（`./FormCard.tsx`）
- Produces: 恢复的会话在刷新后显示历史；"加载更早"按游标追加；遗留 Run 显示"停止生成"并调用中断接口。

**Checks:**

- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground build`

- [ ] **Step 1: 替换 `App.tsx`**

`playground/src/App.tsx`：

```tsx
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createSession, history, HttpError, interrupt, provisionWorkspace, sendMessage, setAdminToken } from "./api.ts";
import { FormCard } from "./FormCard.tsx";
import { applyEvent, finishReply, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";
import { needsInterrupt, toMessages } from "./transcript.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };
// shortcut: one key per browser; a second user on the same browser overwrites it and falls back to a new Session.
const SESSION_KEY = "bv-agent.playground.session";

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
  const abort = useRef<AbortController | null>(null);

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) {
      abort.current?.abort();
      setReady(false);
    }
  };

  const remember = (id: string) => {
    setSessionId(id);
    localStorage.setItem(SESSION_KEY, id);
  };

  const bootstrap = async () => {
    try {
      await provisionWorkspace();
      const saved = localStorage.getItem(SESSION_KEY);
      if (saved) {
        try {
          const page = await history(saved, { limit: 200, order: "desc" });
          remember(saved);
          setMessages(toMessages(page.data, true));
          setOlder(page.cursor.previous ?? null);
          setReady(true);
          return;
        } catch (err) {
          if (!(err instanceof HttpError && err.status === 404)) throw err;
          localStorage.removeItem(SESSION_KEY);
        }
      }
      remember(await createSession());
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
      setMessages([]);
      setOlder(null);
    } catch (err) {
      showError(err);
    }
  };

  const loadEarlier = async () => {
    if (!sessionId || !older) return;
    try {
      const page = await history(sessionId, { cursor: older });
      setMessages((m) => [...toMessages(page.data, true), ...m]);
      setOlder(page.cursor.previous ?? null);
    } catch (err) {
      showError(err);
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
          ? [...closed, { role: "agent", reply: { text: "", status: "interrupted", forms: [] } }]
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

  const visible = messages.filter((m) => m.role === "user" || m.reply.text !== "" || m.reply.forms.length > 0);
  const stranded = !busy && needsInterrupt(messages);

  return (
    <main>
      <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession} disabled={busy}>
          新建会话
        </button>
      </header>
      <section>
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
              {m.reply.text}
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
```

Expected: 刷新后恢复历史；历史中失败或中断的回复带标签；"加载更早"只在还有更早的页时出现；遗留 Run 显示提示与"停止生成"。

- [ ] **Step 2: 追加样式**

在 `playground/src/styles.css` 末尾追加：

```css
.notice {
  margin: 8px 0;
  display: flex;
  gap: 8px;
  align-items: center;
}
```

Expected: 提示行与按钮横向排列。

- [ ] **Step 3: 类型检查与构建**

```bash
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
npx --yes pnpm@12.23.0 --filter bv-agent-playground build
```

Expected: 都通过。

> 浏览器验证：多步恢复流程无法用单测覆盖，在 Task 6 的冒烟中验证。

---

## Task 6: 全量检查与历史冒烟

**Files:**

- Modify: `.scratch/playground-history/plans/01-playground-history.md`（末尾追加"冒烟记录"）

**Interfaces:**

- Consumes: Task 1–5 的全部产物
- Produces: 通过的全量检查与冒烟记录

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck`
- `npx --yes pnpm@12.23.0 --filter bv-agent-playground build`
- `npx --yes pnpm@12.23.0 test`
- `git diff --check`

- [ ] **Step 1: 运行全部自动检查**

```bash
npx --yes pnpm@12.23.0 typecheck
npx --yes pnpm@12.23.0 --filter bv-agent-playground typecheck
npx --yes pnpm@12.23.0 --filter bv-agent-playground build
npx --yes pnpm@12.23.0 test
git diff --check
```

Expected: 全部通过；E2E 默认跳过。

- [ ] **Step 2: 重启网关**

网关需要加载新路由，必须重启（Vite 会自动热更新前端，网关不会）。冒烟仍使用临时数据目录与假 `/me`（与上一批相同）：

```powershell
$env:BACKEND_ME_URL="http://127.0.0.1:9100/me"; $env:PUBLIC_BASE_URL="http://localhost:4400"
$env:TOKEN_KEY="00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
$env:MODEL_PROVIDER="dmxapi"; $env:MODEL_ID="deepseek-v4.1-flash-1017"
$env:DATA_DIR="C:\Users\daneding\AppData\Local\Temp\opencode\bv-data"
npx --yes pnpm@12.23.0 dev
```

Expected: `bv-agent listening on http://127.0.0.1:4400`。

- [ ] **Step 3: 手动冒烟（浏览器）**

1. 打开 `http://localhost:5173`，输入任意 token 进入，发送"请只回复：历史测试"。
   Expected: 正常回复"历史测试"。
2. 刷新页面。
   Expected: 无需重新输入 token；用户消息与 agent 回复都在；回复没有"（失败）"标签；能继续发送。
3. 在刷新后的会话里再发送"请只回复：第二条"。
   Expected: 新消息追加在历史之后，历史保持不变。
4. 用 `localStorage.setItem("bv-agent.playground.session", "ses_不存在的会话")` 篡改会话 ID，然后刷新。
   Expected: 不会卡在错误上；自动进入一个新会话，历史为空，可以正常发送。
5. 发送一条需要较长时间的问题，在流式过程中立刻刷新页面。
   Expected: 恢复历史后出现"该会话可能仍有未结束的 Run…"提示与"停止生成"按钮；点击后提示消失，输入框可用，下一条消息正常回复（无 409）。
6. 制造一个超过 200 条消息的会话（例如连续发送多次简短消息，或直接跳过此项并说明）。
   Expected: 出现"加载更早的消息"；点击后旧消息插到顶部，历史顺序正确。

把结果写入本文件末尾，格式与上一批的"手动冒烟记录"相同。

---

## 设计决策映射

| 决策 | 落地位置 |
| ---- | ---- |
| Q1 只读取当前 Session 的历史 | Task 5 `bootstrap` |
| Q2 `GET /sessions/:id/messages` 透传 `{ data, cursor }` | Task 1、Task 2、Task 3 |
| Q3 最近一页 200 条，按需加载更早 | Task 2 路由接受 `cursor`；Task 5 `loadEarlier` |
| Q4 渲染规则 | Task 4 `toMessages` |
| Q5 `localStorage` 恢复会话 | Task 5 `SESSION_KEY` / `bootstrap` |
| Q6 术语"消息" | `CONTEXT.md` 已更新 |
| Q7 遗留 Run 可中断 | Task 2 路由、Task 3 `interrupt`、Task 5 `interruptRun` |
| Q8 空回复不渲染，实时与历史一致 | Task 5 `visible` 过滤 |
| Q9 只在加载时拉取历史 | Task 5 不在 Run 结束后重新拉取 |

## 假设与未决问题

- **假设 1：** 假 `/me` 服务与网关的临时环境变量在冒烟时可用（与上一批相同）。
- **假设 2：** 历史中的 `assistant` 消息可能只有工具块（例如发起 Form 的那次），按 Q4 不渲染为文本。用户能看到后续回复，但看不到当时的提问内容。
- **假设 3：** SDK 的 `message.list` 分页语义为"用 `cursor.previous` 取更早的一页"，`order: "desc"` 返回最近的消息在前。冒烟第 6 步用于验证。
- **未决问题：** 无。Q1–Q9 已全部确认。

---

请审阅本计划。确认后回复"批准"，我再进入第三阶段执行（`executing-plans`），并在批次提交前做审查。若要修改，请指出 Task 或步骤。

---

## 执行记录与冒烟

**执行中的偏差（实现正确，计划需要补正）：**

1. **`MessageQuery.type` 收窄为联合类型**（Task 1）：SDK 的 `type` 参数是固定字面量联合，`string` 无法通过 typecheck。改为 `MessageType` 联合类型。
2. **`toMessages` 不再丢弃空回复**（Task 4/Q8）：真实数据里，Run 中断时历史是 `user` + 空 `assistant` + `idle interrupted`。原设计在 `idle` 前没有打开的回复时丢弃结束标记，导致刷新后误判"Run 仍未结束"。修正为保留空的结束标记，渲染过滤仍由界面的 `visible` 完成（Q8 的用户可见效果不变）。
3. **"加载更早"按整页判断**（Task 5）：SDK 在只有一页时也会返回 `cursor.previous`。改为 `data.length === 200` 时才显示按钮，短页即视为没有更早的消息。
4. **测试放置**：`host.test.ts` 的两个用例并入现有 `stub()` 模式，而不是另建 SDK 对象；`e2e-app.ts` 不需要改动（`Host` 新增的 `messages` 由真实 SDK 提供）。

**手动冒烟记录：**

执行环境：假 `/me` 服务、临时数据目录、`admin-token` 为任意非空字符串。

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 1 发送并回复 | 通过 | "历史测试"正常回复 |
| 2 刷新恢复历史 | 通过 | 免登录，用户消息与回复都在，可继续发送 |
| 3 恢复后继续追加 | 通过 | "第二条"追加在历史之后 |
| 4 无效会话降级 | 通过 | `ses_x` 篡改后刷新自动新建会话，无卡死 |
| 5 刷新中断后的遗留判断 | 通过（修正后） | 修正前误报"未结束的 Run"；修正后提示消失，历史保留中断标记 |
| 6 加载更早 | 未验证 | 未构造 200 条以上的会话。接口的游标与整页判断已由单测与实测响应确认 |
| 7 遗留 Run 的真实中断 | 未在浏览器复现 | 网关在客户端断开时会主动中断并写入 `idle`，因此"仍在运行的遗留 Run"在该环境下无法自然产生；`POST /sessions/:id/interrupt` 由路由单测与 `curl`（不存在的会话返回 404）覆盖 |

**已知限制：** 空回复（如仅工具调用）在界面上不可见（Q8），所以刷新后可能只剩用户消息。

**审查驱动的追加修正（`code-review` 之后）：**

- **`loadEarlier` 并发与会话切换**（Standards）：增加 `loadingOlder` 与 `sessionRef` 守卫，避免连点重复插入、以及在旧请求返回后污染新会话。
- **分页边界的回复状态**（Standards / Spec）：改为保留原始页并在 "加载更早" 时用 `mergeOlder` 合并后整体重算，不再对每页单独调用 `toMessages`；新增 `mergeOlder` 的边界用例。
- **多步 Run 的标签**（Spec）：一个 Run 内多条 `assistant` 消息改为合并到同一个回复，`idle` 时统一关闭，避免标签挂在被过滤掉的末条上。
- **接口契约**（Standards）：路由解析 `?type=`，并把 `limit` 限制到 200。补了对应路由用例。
