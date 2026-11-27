# 02: 收拢 Session 的一次 Run

**Goal:** 把 `POST /sessions/:id/messages` 的"归属校验、互斥占位、授权检查、流式执行、释放"收进 `sessions.ts` 的一个入口 `send`，路由只负责把结果映射成状态码。

**Architecture:** `createSessions` 对外只剩 `create`、`send`、`replyForm`、`cancelForm`。`send` 返回带类型的 `SendResult`（`not-found` / `busy` / `auth-required` / `started`），不再暴露 `start`、`finish`、`missingAuth`、`stream`。`app.ts` 不再依赖 `store.sessionOwner`。请求体校验提到路由最前。表单与 MCP 接入的代码原样留在 `sessions.ts` 内部，留给后续候选。

**Tech Stack:** TypeScript、Koa、Vitest（`pnpm`）。

**Spec:** 对话中 grilling 第一轮的 8 项决定；评审报告候选 1（`architecture-review-20261127-095419.html`）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 术语用 `CONTEXT.md`：Session、Run、Workspace、Credential。Run 已写入。
- ADR-0001：进程内运行 SDK。锁保持进程内，不做跨进程锁。
- 对外行为只有一处允许变化：请求体不合法时先返回 400，不占锁、不触发 token 续期。新顺序 400 → 404 → 409 → 428。
- `send` 在第一个 `await` 之前完成归属校验与占位（并发安全）。
- 模块仍返回 SSE（`{ headers, body }`），不拆成事件迭代器。
- MCP 接入（`registerOAuthServers`）时机不变，仍在流内部。
- 不改 `package.json`、`pnpm-lock.yaml`、`forms.ts`、`workspace.ts`、`oauth.ts`。
- 已知缺口（不在本计划内）：① 接入 MCP 失败时流无声结束（留给候选 3）；② 客户端在授权检查期间断开时，Run 仍会启动，这是原有行为，窗口略有扩大。

**Precondition:** 暂存区的基线改动已提交，且根目录 `package.json` / `pnpm-lock.yaml` 里多出的 `effect` 已处理，否则本次 diff 会混入无关内容。由 `executing-plans` 在开始前确认。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts`

---

## Task 1: 在 sessions 中新增 `send`（过渡期与旧方法并存）

**Files:**

- Modify: `src/sessions.ts`（类型、`stream` 提取为局部函数、新增 `send`）
- Test: `src/sessions.test.ts`

**Interfaces:**

- Consumes: `createSessions` 现有依赖；`deps.store.sessionOwner(sessionId): string | undefined`（`Store` 已有）
- Produces:
  ```ts
  export type SendResult =
    | { kind: "not-found" }
    | { kind: "busy" }
    | { kind: "auth-required"; servers: string[] }
    | { kind: "started"; sse: Pick<ReturnType<typeof openSse>, "headers" | "body"> };
  send(userId: string, sessionId: string, text: string, signal: AbortSignal): Promise<SendResult>
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts`

- [ ] **Step 1: 调整测试助手并写失败的行为测试**

在 `src/sessions.test.ts` 顶部导入改为：

```ts
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
```

把 `fakeStore`、`fakeOAuth`、`makeSessions` 三段（原第 59–69 行）替换为：

```ts
const fakeStore = { listMcpServers: () => [], saveSession: () => {}, sessionOwner: () => "alice" };
const fakeOAuth = { accessToken: async () => null };

const makeSessions = (host: unknown, over: { store?: object; oauth?: object } = {}) =>
  createSessions({
    host: host as any,
    store: { ...fakeStore, ...over.store } as any,
    oauth: { ...fakeOAuth, ...over.oauth } as any,
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });

const sseOf = (result: SendResult) => {
  if (result.kind !== "started") throw new Error(`expected started, got ${result.kind}`);
  return result.sse;
};

const open = async (sessions: ReturnType<typeof makeSessions>, signal = new AbortController().signal) =>
  sseOf(await sessions.send("alice", "ses_1", "hi", signal));

const oauthServer = { name: "s", url: "http://mcp.local", oauth: {} };
const done = { type: "session.execution.succeeded", data: { sessionID: "ses_1" } };
```

在文件末尾追加：

```ts
describe("send", () => {
  const send = (sessions: ReturnType<typeof makeSessions>) =>
    sessions.send("alice", "ses_1", "hi", new AbortController().signal);

  it("returns not-found for a session owned by someone else, without prompting", async () => {
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([]), log), { store: { sessionOwner: () => "bob" } });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
  });

  it("returns busy while a Run is in progress", async () => {
    const ch = channel();
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()));
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    ch.push(done);
    ch.close();
    await collect(first.body);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const ch = channel();
    const slowOAuth = {
      accessToken: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return "t";
      },
    };
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: slowOAuth,
    });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    ch.push(done);
    ch.close();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the missing servers and releases the Session", async () => {
    let token: string | null = null;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: { accessToken: async () => token },
    });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    token = "t";
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when the authorization check throws", async () => {
    let fail = true;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      store: { listMcpServers: () => [oauthServer] },
      oauth: {
        accessToken: async () => {
          if (fail) throw new Error("token endpoint down");
          return "t";
        },
      },
    });
    await expect(send(sessions)).rejects.toThrow("token endpoint down");
    fail = false;
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session once the Run ends", async () => {
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()));
    await collect(sseOf(await send(sessions)).body);
    expect((await send(sessions)).kind).toBe("started");
  });
});
```

Expected: 文件因 `send` 不存在而类型/运行失败。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/sessions.test.ts
```

Expected: `send` 相关 6 个用例红灯（`sessions.send is not a function`），其余旧用例仍通过。

- [ ] **Step 3: 实现 `send`**

在 `src/sessions.ts` 顶部 `sessionOf` 之后加：

```ts
export type SendResult =
  | { kind: "not-found" }
  | { kind: "busy" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "started"; sse: Pick<ReturnType<typeof openSse>, "headers" | "body"> };
```

把返回对象里的 `stream(userId, sessionId, text, signal) { ... }` 方法整体（原第 92–137 行，函数体一字不改）剪出来，放到 `pendingForm` 之后、`return {` 之前，写成局部函数：

```ts
  const stream = (userId: string, sessionId: string, text: string, signal: AbortSignal) => {
    // ...原 stream 方法体，原样保留...
  };

  // shortcut: in-process lock, valid for a single gateway instance (ADR-0001); use a shared lock if the gateway is ever scaled out.
  const send = async (userId: string, sessionId: string, text: string, signal: AbortSignal): Promise<SendResult> => {
    if (deps.store.sessionOwner(sessionId) !== userId) return { kind: "not-found" };
    if (running.has(sessionId)) return { kind: "busy" };
    running.add(sessionId);
    let streaming = false;
    try {
      const servers = await missingAuth(userId);
      if (servers.length > 0) return { kind: "auth-required", servers };
      const sse = stream(userId, sessionId, text, signal);
      streaming = true;
      return { kind: "started", sse };
    } finally {
      if (!streaming) running.delete(sessionId);
    }
  };
```

返回对象里原 `stream(...) {...}` 一段换成 `stream,`，并在 `create` 之后加 `send,`。`start`、`finish`、`missingAuth` 暂时保留。

Expected: 新增 6 个用例转绿；旧用例不受影响。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run src/sessions.test.ts
pnpm typecheck
```

Expected: 两者通过。

---

## Task 2: 路由改用 `send`，移除 `store` 依赖

**Files:**

- Modify: `src/app.ts`（第 1–31 行依赖类型、第 57–97 行路由）
- Modify: `src/server.ts:41`
- Modify: `test/helpers/e2e-app.ts:73-79`
- Modify: `.scratch/sse-http-e2e.ts:33`（删除 `store,` 一行，脚本不在 tsconfig 内，仅保持可运行）
- Test: `src/app.test.ts`

**Interfaces:**

- Consumes: `SendResult`、`sessions.send` from Task 1
- Produces: `createApp(deps)`，其中 `deps.sessions` 为 `{ create; send; replyForm; cancelForm }`，且没有 `store`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 改写 app 测试（先红）**

在 `src/app.test.ts`：

1. 顶部加 `import type { SendResult } from "./sessions.ts";`。
2. `sessionsStub` 改为：

```ts
const sessionsStub = (over: Record<string, unknown> = {}) => ({
  create: async () => "ses_1",
  send: async (): Promise<SendResult> => ({
    kind: "started",
    sse: { headers: { "content-type": "text/event-stream" }, body: Readable.from(["data: {}\n\n"]) as any },
  }),
  replyForm: async () => {},
  cancelForm: async () => {},
  ...over,
});
```

3. `deps` 中删除 `store: { sessionOwner: ... },` 一行。
4. 删除原 4 个用例："returns 404 for a session owned by someone else"、"returns 428 ... releases the session"、"returns 409 when the session is already running"、"claims the session before any await ..."（锁的行为已在 Task 1 的 `send` 测试里用真实的锁覆盖）。
5. 在同一 `describe("routes")` 里加：

```ts
  it("returns 400 for an invalid body before touching the session", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({ send: async (...args: unknown[]) => void calls.push(args) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_x/messages", {});
      expect(res.status).toBe(400);
      expect(calls).toEqual([]);
    });
  });

  it.each([
    [{ kind: "not-found" }, 404, { error: "not found" }],
    [{ kind: "busy" }, 409, { error: "session is busy" }],
    [{ kind: "auth-required", servers: ["secure"] }, 428, { error: "authorization required", servers: ["secure"] }],
  ])("maps the send result %j to status %i", async (result, status, body) => {
    const sessions = sessionsStub({ send: async () => result });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await postMessage(base, "ses_1");
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual(body);
    });
  });

  it("streams the SSE body when the Run starts", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postMessage(base, "ses_1");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(await res.text()).toContain("data: {}");
    });
  });

  it("passes the user, session and text to send", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      send: async (...args: unknown[]) => {
        calls.push(args.slice(0, 3));
        return { kind: "busy" };
      },
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await postMessage(base, "ses_1");
      expect(calls).toEqual([["alice", "ses_1", "hi"]]);
    });
  });
```

Expected: 新用例因路由仍调用 `start`/`missingAuth` 而红灯。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 上述新用例失败（`deps.sessions.start is not a function` 或 `store` 相关错误），其余表单路由用例通过。

- [ ] **Step 3: 改写 `src/app.ts`**

删除 `import { PassThrough } from "node:stream";` 与 `import type { Store } from "./store.ts";`，加 `import type { SendResult } from "./sessions.ts";`。`deps.sessions` 与 `store` 改为：

```ts
  sessions: {
    create(userId: string): Promise<string>;
    send(userId: string, sessionId: string, text: string, signal: AbortSignal): Promise<SendResult>;
    replyForm(userId: string, sessionId: string, formId: string, answer: unknown): Promise<void>;
    cancelForm(userId: string, sessionId: string, formId: string, message?: string): Promise<void>;
  };
}) {
```

（`store` 一行整体删除。）把 `/sessions/:id/messages` 路由整体替换为：

```ts
  router.post("/sessions/:id/messages", auth, async (ctx) => {
    const parsed = MessageBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "text is required" };
      return;
    }
    const controller = new AbortController();
    ctx.res.on("close", () => controller.abort());
    const result = await deps.sessions.send(ctx.state.userId, ctx.params.id, parsed.data.text, controller.signal);
    switch (result.kind) {
      case "not-found":
        ctx.status = 404;
        ctx.body = { error: "not found" };
        return;
      case "busy":
        ctx.status = 409;
        ctx.body = { error: "session is busy" };
        return;
      case "auth-required":
        ctx.status = 428;
        ctx.body = { error: "authorization required", servers: result.servers };
        return;
      case "started":
        ctx.status = 200;
        ctx.set(result.sse.headers);
        ctx.body = result.sse.body;
    }
  });
```

- [ ] **Step 4: 更新装配处**

`src/server.ts` 第 41 行改为：

```ts
const app = createApp({ verify: createVerifier(config.BACKEND_ME_URL), workspaces, oauth, sessions });
```

`test/helpers/e2e-app.ts` 的 `createApp({...})` 中删除 `store,` 一行。`.scratch/sse-http-e2e.ts` 的 `createApp({...})` 中同样删除 `store,`（第 33 行；`createSessions` 里的 `store,` 保留）。

- [ ] **Step 5: 运行测试与类型检查**

```bash
pnpm vitest run src/app.test.ts src/sessions.test.ts
pnpm typecheck
```

Expected: 两者通过；类型检查证明所有 `createApp` 调用点都已更新。

---

## Task 3: 删除过渡期方法，迁移旧 stream 测试，完整验证

**Files:**

- Modify: `src/sessions.ts`（返回对象）
- Modify: `src/sessions.test.ts`（`describe("stream")` 与 `describe("pending forms")` 的调用）
- Modify: `.scratch/raw-sse-e2e.ts`
- Test: 全量

**Interfaces:**

- Consumes: Task 1 的 `send`、`open` 测试助手
- Produces: `createSessions` 返回 `{ create, send, replyForm, cancelForm }`

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E 命令见顶部 Checks

- [ ] **Step 1: 迁移旧测试对 `stream` 的调用（先让测试不再依赖旧方法）**

`describe("stream", ...)` 改名 `describe("run", ...)`。三处写法替换：

```ts
// 之前
const sse = makeSessions(fakeHost(() => events(list), log)).stream("alice", "ses_1", "hi", new AbortController().signal);
// 之后
const sse = await open(makeSessions(fakeHost(() => events(list), log)));
```

```ts
// 之前（客户端断开用例）
const sse = makeSessions(fakeHost(() => events([]), log)).stream("alice", "ses_1", "hi", controller.signal);
// 之后
const sse = await open(makeSessions(fakeHost(() => events([]), log)), controller.signal);
```

`describe("pending forms")` 中 6 处：

```ts
// 之前
const sse = sessions.stream("alice", "ses_1", "hi", new AbortController().signal);
// 之后
const sse = await open(sessions);
```

用 `grep` 确认 `\.stream\(` 在该文件中为 0 处。

Expected: 此时全部测试仍通过（`stream` 还在，但已无调用者）。

```bash
pnpm vitest run src/sessions.test.ts
```

- [ ] **Step 2: 删除过渡方法**

`src/sessions.ts` 返回对象改为只含：

```ts
  return {
    async create(userId: string): Promise<string> {
      // ...原样...
    },

    send,

    async replyForm(...) { /* 原样 */ },

    async cancelForm(...) { /* 原样 */ },
  };
```

即删除 `start`、`finish`、`missingAuth`、`stream,` 四项。

- [ ] **Step 3: 更新 `.scratch/raw-sse-e2e.ts`**

在 `const sessions = createSessions({...});` 之后加：

```ts
const sse = async (...args: Parameters<typeof sessions.send>) => {
  const result = await sessions.send(...args);
  if (result.kind !== "started") throw new Error(result.kind);
  return result.sse;
};
```

并把第 49 行行首的 `const sse2 = sessions.stream("alice", id, ` 换成 `const sse2 = await sse("alice", id, `（后面的提示词和 `c2.signal);` 不动）。

- [ ] **Step 4: 确认没有遗留引用**

```bash
git grep -nE "sessions\.(start|finish|stream|missingAuth)|sessionOwner" -- src test scripts
```

Expected: 只剩 `src/sessions.ts` 里 `deps.store.sessionOwner` 与 `src/store.ts`、`src/store.test.ts`。

- [ ] **Step 5: 全量验证**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查通过；单元测试全部通过（用例总数相对 51 减 4 加 10 左右），E2E 默认跳过。

- [ ] **Step 6: E2E（真实 OpenCode）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts
```

Expected: `form-flow` 4 个、`sse-http` 1 个用例全部通过，证明 HTTP → `send` → SSE → 表单回复整条链路没有回退。

浏览器验证：跳过，本次不涉及前端。
