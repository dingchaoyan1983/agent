# 04: 合并 Workspace 的 MCP 接入

**Goal:** 把 OAuth MCP Server 的"授权检查 + 接入 + 状态确认"合并成 `src/mcp.ts` 的一个模块 `createMcpAccess`，在开流之前完成；接入失败（服务器不可达、token 被拒）从"Run 照常启动、模型缺工具"变成明确的结果：428 或 502。

**Architecture:** `createMcpAccess({ host, store, oauth })` 只有一个入口 `prepare(userId, directory)`，返回 `McpResult`（`ready` / `auth-required` / `unavailable`）。`createSessions` 注入 `mcp`，`send` 在占锁之后、`startRun` 之前调用 `prepare`；非 `ready` 时沿用现有的释放路径。`SendResult` 新增 `mcp-unavailable`，路由映射 502。`createSessions` 不再依赖 `oauth`，也不再调用 `store.listMcpServers`。

**Tech Stack:** TypeScript、Koa、Vitest（`pnpm`）；真实 `@opencode/sdk` 用于集成用例。

**Spec:** 对话中 grilling 两轮共 12 项决定；评审报告候选 3；`.scratch/mcp-failure-spike.ts`（实测记录）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 术语用 `CONTEXT.md`：Run、Workspace、Credential、MCP Server、授权、**接入**（已写入）。
- 实测事实（spike，SDK 2.4.1）：`mcp.connect` 在连接失败时**不抛错**，返回后 `mcp.list` 立刻给出最终状态——关闭的端口 → `failed`，401 → `needs_auth`，正常 → `connected`。`Mcp.Server` 状态集合为 `connected` / `pending` / `disabled` / `failed` / `needs_auth`。
- 只有 `connected` 算成功；`needs_auth` → `auth-required`；`failed`、`pending`、`disabled`、不在列表中 → `unavailable`。
- 先为每个 OAuth Server 取一次 token；有任何缺失，返回 `auth-required` 并列出**全部**缺失的 Server，**不调用** `add`/`connect`。取 token 的异常照常向上抛（由 `send` 释放锁后重新抛出）。
- 两种失败并存时 `auth-required` 优先。
- `add`/`connect`/`list` 抛异常 → 该 Server 记为 `unavailable`，原始错误只写 `console.error`，不向上抛，也不进入返回值。
- 响应只含 Server 名：502 体为 `{ error: "mcp unavailable", servers }`，428 体不变。
- 范围：只管 OAuth 的 MCP Server；多个 Server 串行；每次 Run 重新 `add` + `connect`，不缓存；不加超时；`send`/表单/SSE 其余行为不动。
- 不改 `package.json`、`pnpm-lock.yaml`、`forms.ts`、`oauth.ts`、`workspace.ts`、`store.ts`。
- 已知缺口（不在本计划内）：① 非 OAuth 的 MCP Server（写入 `opencode.jsonc`）的状态仍无人检查；② 一个黑洞式的 MCP 会让 `send` 一直等，没有超时；③ 客户端在 `prepare` 期间断开时，Run 仍会启动（批次 02 已记）；④ `pnpm install` 因 `pnpm-workspace.yaml` 缺 `packages` 字段而报错，与本计划无关。

**Precondition:** 工作区基线为提交 `1a83070`；`CONTEXT.md`（新增"接入"）、本计划文件和 `.scratch/mcp-failure-spike.ts` 是未提交的，属于本批。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts`

---

## Task 1: 新增 `src/mcp.ts`（独立模块，先不接线）

**Files:**

- Create: `src/mcp.ts`
- Test: `src/mcp.test.ts`（新建）

**Interfaces:**

- Consumes: `Host` from `src/host.ts`；`Store["listMcpServers"]`；`createOAuth(...)["accessToken"]`
- Produces:
  ```ts
  export type McpResult =
    | { kind: "ready" }
    | { kind: "auth-required"; servers: string[] }
    | { kind: "unavailable"; servers: string[] };
  export function createMcpAccess(deps: {
    host: Host;
    store: Pick<Store, "listMcpServers">;
    oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
  }): { prepare(userId: string, directory: string): Promise<McpResult> };
  export type McpAccess = ReturnType<typeof createMcpAccess>;
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 写失败的行为测试**

新建 `src/mcp.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMcpAccess } from "./mcp.ts";

type Status = { status: string; error?: string } | null;

const setup = (
  o: {
    servers?: string[];
    tokens?: Record<string, string | null>;
    statuses?: Record<string, Status>;
    throwOn?: { add?: string; connect?: string; list?: boolean };
  } = {},
) => {
  const names = o.servers ?? ["a"];
  const calls = { tokens: [] as string[], add: [] as any[], connect: [] as any[] };
  const store = {
    listMcpServers: () => [
      ...names.map((name) => ({
        name,
        url: `http://${name}.local/mcp`,
        oauth: { authorizationUrl: "x", tokenUrl: "y", clientId: "c" },
      })),
      { name: "plain", url: "http://plain.local/mcp", oauth: null },
    ],
  };
  const oauth = {
    accessToken: async (_userId: string, name: string) => {
      calls.tokens.push(name);
      return o.tokens && name in o.tokens ? o.tokens[name] : `tok-${name}`;
    },
  };
  const host = {
    mcp: {
      add: async (input: any) => {
        if (o.throwOn?.add === input.server) throw new Error("add boom");
        calls.add.push(input);
      },
      connect: async (input: any) => {
        if (o.throwOn?.connect === input.server) throw new Error("connect boom");
        calls.connect.push(input);
      },
      list: async () => {
        if (o.throwOn?.list) throw new Error("list boom");
        return {
          data: names.flatMap((name) => {
            const status = o.statuses && name in o.statuses ? o.statuses[name] : { status: "connected" };
            return status ? [{ name, status }] : [];
          }),
        };
      },
    },
  };
  return { calls, mcp: createMcpAccess({ host: host as any, store: store as any, oauth: oauth as any }) };
};

const prepare = (s: ReturnType<typeof setup>) => s.mcp.prepare("alice", "/ws/alice");
const location = { directory: "/ws/alice" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMcpAccess.prepare", () => {
  it("adds and connects every OAuth server with its token and reports ready", async () => {
    const s = setup({ servers: ["a", "b"] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.calls.add).toEqual([
      { server: "a", location, config: { type: "remote", url: "http://a.local/mcp", headers: { Authorization: "Bearer tok-a" } } },
      { server: "b", location, config: { type: "remote", url: "http://b.local/mcp", headers: { Authorization: "Bearer tok-b" } } },
    ]);
    expect(s.calls.connect).toEqual([
      { server: "a", location },
      { server: "b", location },
    ]);
  });

  it("fetches each token once and ignores servers without OAuth", async () => {
    const s = setup({ servers: ["a", "b"] });
    await prepare(s);
    expect(s.calls.tokens).toEqual(["a", "b"]);
  });

  it("is ready without touching the host when no OAuth server is registered", async () => {
    const s = setup({ servers: [] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.calls).toEqual({ tokens: [], add: [], connect: [] });
  });

  it("returns auth-required listing every missing credential, without adding or connecting", async () => {
    const s = setup({ servers: ["a", "b", "c"], tokens: { a: null, c: null } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a", "c"] });
    expect(s.calls.add).toEqual([]);
    expect(s.calls.connect).toEqual([]);
  });

  it("returns auth-required when the server rejects the token", async () => {
    const s = setup({ servers: ["a", "b"], statuses: { a: { status: "needs_auth", error: "Unauthorized" } } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a"] });
  });

  it.each([
    ["failed", { status: "failed", error: "fetch failed" }],
    ["pending", { status: "pending" }],
    ["disabled", { status: "disabled" }],
    ["absent from the list", null],
  ] as [string, Status][])("returns unavailable when the server is %s", async (_label, status) => {
    const s = setup({ servers: ["a", "b"], statuses: { a: status } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
  });

  it("prefers auth-required when one server needs auth and another is unavailable", async () => {
    const s = setup({
      servers: ["a", "b"],
      statuses: { a: { status: "failed", error: "down" }, b: { status: "needs_auth", error: "Unauthorized" } },
    });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["b"] });
  });

  it("marks a server unavailable when add throws, and still connects the others", async () => {
    const s = setup({ servers: ["a", "b"], throwOn: { add: "a" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
    expect(s.calls.connect).toEqual([{ server: "b", location }]);
  });

  it("marks a server unavailable when connect throws", async () => {
    const s = setup({ servers: ["a"], throwOn: { connect: "a" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
  });

  it("marks servers unavailable when list throws", async () => {
    const s = setup({ servers: ["a", "b"], throwOn: { list: true } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a", "b"] });
  });

  it("keeps internal error text out of the result", async () => {
    const s = setup({ statuses: { a: { status: "failed", error: "fetch failed: internal-secret-host" } } });
    expect(JSON.stringify(await prepare(s))).not.toContain("internal-secret-host");
  });

  it("lets a token lookup failure propagate", async () => {
    const mcp = createMcpAccess({
      host: {} as any,
      store: { listMcpServers: () => [{ name: "a", url: "http://a", oauth: {} }] } as any,
      oauth: {
        accessToken: async () => {
          throw new Error("token endpoint down");
        },
      } as any,
    });
    await expect(mcp.prepare("alice", "/ws/alice")).rejects.toThrow("token endpoint down");
  });
});
```

Expected: 文件因 `./mcp.ts` 不存在而整体失败。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 红灯，原因是 `Failed to resolve import "./mcp.ts"`。

- [ ] **Step 3: 实现模块**

新建 `src/mcp.ts`：

```ts
import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";

export type McpResult =
  | { kind: "ready" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "unavailable"; servers: string[] };

export function createMcpAccess(deps: {
  host: Host;
  store: Pick<Store, "listMcpServers">;
  oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
}) {
  return {
    async prepare(userId: string, directory: string): Promise<McpResult> {
      const location = { directory };
      const servers = deps.store.listMcpServers().filter((s) => s.oauth);

      const tokens = new Map<string, string>();
      const missing: string[] = [];
      for (const s of servers) {
        const token = await deps.oauth.accessToken(userId, s.name);
        if (token) tokens.set(s.name, token);
        else missing.push(s.name);
      }
      if (missing.length > 0) return { kind: "auth-required", servers: missing };

      const needsAuth: string[] = [];
      const unavailable: string[] = [];
      for (const s of servers) {
        try {
          await deps.host.mcp.add({
            server: s.name,
            location,
            config: { type: "remote", url: s.url, headers: { Authorization: `Bearer ${tokens.get(s.name)}` } },
          });
          await deps.host.mcp.connect({ server: s.name, location });
          const { data } = await deps.host.mcp.list({ location });
          const status = data.find((entry) => entry.name === s.name)?.status;
          if (status?.status === "connected") continue;
          console.error(`mcp ${s.name} is not connected:`, status);
          (status?.status === "needs_auth" ? needsAuth : unavailable).push(s.name);
        } catch (err) {
          console.error(`mcp ${s.name} failed to connect:`, err);
          unavailable.push(s.name);
        }
      }
      if (needsAuth.length > 0) return { kind: "auth-required", servers: needsAuth };
      if (unavailable.length > 0) return { kind: "unavailable", servers: unavailable };
      return { kind: "ready" };
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
```

Expected: 新增用例转绿。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run src/mcp.test.ts
pnpm typecheck
```

Expected: 两者通过。若类型检查对 `data.find(...)?.status` 的联合类型报错，只调整类型写法（例如把 `status` 读成 `{ status: string } | undefined`），不改行为。

---

## Task 2: `send` 改用 `prepare`，路由映射 502，装配 `mcp`

**Files:**

- Modify: `src/sessions.ts`
- Modify: `src/app.ts`（`send` 路由的 `switch`）
- Modify: `src/server.ts`
- Modify: `test/helpers/e2e-app.ts`
- Modify: `.scratch/raw-sse-e2e.ts`、`.scratch/sse-http-e2e.ts`（spike 脚本不在 tsconfig 内，仅保持可运行）
- Test: `src/sessions.test.ts`、`src/app.test.ts`

**Interfaces:**

- Consumes: `createMcpAccess`、`McpAccess`、`McpResult` from Task 1
- Produces:
  - `SendResult` 新增 `{ kind: "mcp-unavailable"; servers: string[] }`
  - `createSessions(deps: { host; store: Pick<Store, "sessionOwner" | "saveSession">; mcp: Pick<McpAccess, "prepare">; forms; model; directoryOf })`，不再有 `oauth`
  - `createApp` 的 `deps` 不变（仍有 `oauth` 供授权路由使用）

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts src/app.test.ts src/mcp.test.ts`

- [ ] **Step 1: 改写 app 测试（先红）**

`src/app.test.ts` 里 `it.each` 的映射表（含 `auth-required` 那一行）新增一行：

```ts
    [{ kind: "mcp-unavailable", servers: ["secure"] }, 502, { error: "mcp unavailable", servers: ["secure"] }],
```

Expected: 该行因路由缺少 `mcp-unavailable` 分支而红灯。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 1 个用例失败，其余通过。

- [ ] **Step 3: 改写 `src/app.ts`**

`send` 路由的 `switch` 里，在 `auth-required` 分支之后加：

```ts
      case "mcp-unavailable":
        ctx.status = 502;
        ctx.body = { error: "mcp unavailable", servers: result.servers };
        return;
```

- [ ] **Step 4: 改写 sessions 测试（先红）**

`src/sessions.test.ts`：

1. 导入加 `import type { McpAccess } from "./mcp.ts";`。
2. `fakeHost` 里删除 `mcp: { add: async () => {}, connect: async () => {} },` 一行（`sessions` 不再调用 `host.mcp`）。
3. 把 `fakeStore`、`fakeOAuth`、`makeSessions` 三段替换为：

```ts
const fakeStore = { saveSession: () => {}, sessionOwner: () => "alice" };
const ready = { kind: "ready" } as const;

const makeSessions = (
  host: unknown,
  over: { store?: object; mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: host as any,
    store: { ...fakeStore, ...over.store } as any,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: host as any }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });
```

4. 删除 `const oauthServer = { ... };` 一行。
5. 整个 `describe("send", ...)` 替换为：

```ts
describe("send", () => {
  const send = (sessions: ReturnType<typeof makeSessions>) =>
    sessions.send("alice", "ses_1", "hi", new AbortController().signal);

  const recordingMcp = (result: Awaited<ReturnType<McpAccess["prepare"]>> = ready) => {
    const calls: unknown[][] = [];
    return {
      calls,
      mcp: {
        prepare: async (...args: unknown[]) => {
          calls.push(args);
          return result;
        },
      } as Pick<McpAccess, "prepare">,
    };
  };

  it("returns not-found for a session owned by someone else, without prompting or preparing MCP", async () => {
    const log = newLog();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(() => events([]), log), { store: { sessionOwner: () => "bob" }, mcp });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
    expect(log.prompts).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("returns busy while a Run is in progress, without preparing MCP again", async () => {
    const ch = channel();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), { mcp });
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    expect(calls).toHaveLength(1);
    ch.push(done);
    ch.close();
    await collect(first.body);
  });

  it("prepares MCP for the user's Workspace before starting the Run", async () => {
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), { mcp });
    await collect(sseOf(await send(sessions)).body);
    expect(calls).toEqual([["alice", "/ws/alice"]]);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const ch = channel();
    const slow = {
      prepare: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return ready;
      },
    };
    const sessions = makeSessions(fakeHost(ch.iterate, newLog()), { mcp: slow });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    ch.push(done);
    ch.close();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the servers and releases the Session", async () => {
    let result: Awaited<ReturnType<McpAccess["prepare"]>> = { kind: "auth-required", servers: ["s"] };
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([done]), log), { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    expect(log.prompts).toEqual([]);
    result = ready;
    await collect(sseOf(await send(sessions)).body);
  });

  it("returns mcp-unavailable with the servers, does not start the Run, and releases the Session", async () => {
    let result: Awaited<ReturnType<McpAccess["prepare"]>> = { kind: "unavailable", servers: ["s"] };
    const log = newLog();
    const sessions = makeSessions(fakeHost(() => events([done]), log), { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "mcp-unavailable", servers: ["s"] });
    expect(log.prompts).toEqual([]);
    result = ready;
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when preparing MCP throws", async () => {
    let fail = true;
    const sessions = makeSessions(fakeHost(() => events([done]), newLog()), {
      mcp: {
        prepare: async () => {
          if (fail) throw new Error("token endpoint down");
          return ready;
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

Expected: 这些用例此时因 `createSessions` 仍使用旧依赖而红灯（`deps.store.listMcpServers is not a function` 等）。

- [ ] **Step 5: 运行并确认红灯**

```bash
pnpm vitest run src/sessions.test.ts
```

Expected: `send` 与 `run` 相关用例失败。

- [ ] **Step 6: 改写 `src/sessions.ts`**

1. 导入：删除 `import type { createOAuth } from "./oauth.ts";` 与 `type OAuth = ...;`，新增 `import type { McpAccess } from "./mcp.ts";`。
2. `SendResult` 增加一行：

```ts
  | { kind: "mcp-unavailable"; servers: string[] }
```

3. `createSessions` 的 `deps`：

```ts
export function createSessions(deps: {
  host: Host;
  store: Pick<Store, "sessionOwner" | "saveSession">;
  mcp: Pick<McpAccess, "prepare">;
  forms: Pick<Forms, "observe" | "clear">;
  model: { providerID: string; id: string };
  directoryOf: (userId: string) => string | undefined;
}) {
```

4. 删除整个 `missingAuth` 与 `registerOAuthServers`。
5. `startRun` 里删除 `const directory = deps.directoryOf(userId)!;` 与 `await registerOAuthServers(userId, directory);` 两行。
6. `send` 的 `try` 块替换为：

```ts
    try {
      const mcp = await deps.mcp.prepare(userId, deps.directoryOf(userId)!);
      if (mcp.kind === "auth-required") return { kind: "auth-required", servers: mcp.servers };
      if (mcp.kind === "unavailable") return { kind: "mcp-unavailable", servers: mcp.servers };
      const sse = startRun(userId, sessionId, text, signal);
      streaming = true;
      return { kind: "started", sse };
    } finally {
```

- [ ] **Step 7: 更新装配处**

`src/server.ts`：加 `import { createMcpAccess } from "./mcp.ts";`；在 `const forms = createForms({ host });` 之后加 `const mcp = createMcpAccess({ host, store, oauth });`；`createSessions({ host, store, mcp, forms, model: ..., directoryOf: ... })`（删除 `oauth,`，同时把此前被弄歪缩进的 `    forms,` 修成与其它行一致的两空格缩进）。

`test/helpers/e2e-app.ts`：加 `import { createMcpAccess } from "../../src/mcp.ts";`；`const mcp = createMcpAccess({ host, store, oauth });` 放在 `createSessions` 之前；`createSessions({ host, store, mcp, forms, model, directoryOf })`（删除 `oauth,`）；`createApp` 的参数不变。

`.scratch/raw-sse-e2e.ts`、`.scratch/sse-http-e2e.ts`：同样加入 `createMcpAccess` 的导入与 `mcp` 传参（`createSessions` 里用 `mcp,` 取代 `oauth,`）。

- [ ] **Step 8: 运行测试与类型检查**

```bash
pnpm vitest run src/sessions.test.ts src/app.test.ts src/mcp.test.ts
pnpm typecheck
```

Expected: 全部通过；类型检查证明所有 `createSessions` 调用点都已更新。

---

## Task 3: 真实 SDK 集成用例、遗留核对、完整验证

**Files:**

- Modify: `test/fixtures/fake-mcp.ts`（新增 `startUnauthorizedMcp`）
- Modify: `src/integration.test.ts`（新增一个 `describe`）
- Create: 无；`.scratch/mcp-failure-spike.ts` 随本批提交，不再改动

**Interfaces:**

- Consumes: `createMcpAccess` from Task 1；`startFakeMcp`（现有）；`buildWorkspaceConfig` from `src/workspace.ts`
- Produces: `startUnauthorizedMcp(): Promise<{ url: string; close(): Promise<void> }>`

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E 命令见顶部 Checks

- [ ] **Step 1: 新增 401 假服务器**

`test/fixtures/fake-mcp.ts` 末尾追加：

```ts

export async function startUnauthorizedMcp() {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(401, { "content-type": "application/json", "www-authenticate": 'Bearer realm="mcp"' }).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
```

- [ ] **Step 2: 写集成用例（用真实 SDK，复现 spike 的三种情况）**

`src/integration.test.ts`：导入改为

```ts
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
```

并新增

```ts
import { createMcpAccess } from "./mcp.ts";
import { buildWorkspaceConfig } from "./workspace.ts";
import { startFakeMcp, startUnauthorizedMcp } from "../test/fixtures/fake-mcp.ts";
```

（替换原有的 `startFakeMcp` 单独导入。）文件末尾追加：

```ts

describe("MCP access against the real SDK", () => {
  it("maps real connection outcomes to ready, auth-required and unavailable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-mcp-"));
    const good = await startFakeMcp();
    const rejecting = await startUnauthorizedMcp();
    const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
    const oauth = { accessToken: async () => "t" };
    const oauthConfig = { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" };

    const prepareFor = async (name: string, url: string) => {
      const store = openStore(":memory:");
      store.addMcpServer({ name, url, oauth: oauthConfig });
      const directory = join(dir, name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
      try {
        return await createMcpAccess({ host, store, oauth }).prepare("alice", directory);
      } finally {
        store.close();
      }
    };

    try {
      expect(await prepareFor("good", good.url)).toEqual({ kind: "ready" });
      expect(await prepareFor("rejecting", rejecting.url)).toEqual({ kind: "auth-required", servers: ["rejecting"] });
      expect(await prepareFor("down", "http://127.0.0.1:1/mcp")).toEqual({ kind: "unavailable", servers: ["down"] });
    } finally {
      await host.close();
      await good.close();
      await rejecting.close();
    }
  }, 60_000);
});
```

Expected: 用例通过，三种结果与 spike 的实测一致。若 `prepare` 对某个情形返回的结果与 spike 不同，说明 SDK 行为与实测不一致，停下来并报告，不要改断言来迁就。

```bash
pnpm vitest run src/integration.test.ts
```

- [ ] **Step 3: 确认遗留已清理**

```bash
git grep -nE "missingAuth|registerOAuthServers|deps\.oauth|createOAuth" -- src/sessions.ts src/sessions.test.ts
git grep -nE "listMcpServers" -- src
```

Expected: 第一条无输出；第二条只出现在 `src/store.ts`、`src/store.test.ts`、`src/mcp.ts`、`src/mcp.test.ts`、`src/oauth.ts`、`src/workspace.ts`（`provision` 写配置用）。

- [ ] **Step 4: 全量验证**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查通过；单元测试全部通过（新增 `mcp.test.ts` 15 个用例，`sessions.test.ts` 的 `send` 用例由 6 个变为 8 个，`app.test.ts` 增 1 个，集成用例增 1 个）；E2E 默认跳过。

- [ ] **Step 5: E2E（真实 OpenCode）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts
```

Expected: `form-flow` 4 个、`sse-http` 1 个全部通过，证明 `prepare` 提前到开流之前后，Workspace 里没有 OAuth Server 时整条链路不受影响。

浏览器验证：跳过，本次不涉及前端。
