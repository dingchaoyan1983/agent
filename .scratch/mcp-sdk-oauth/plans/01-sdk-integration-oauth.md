# 01: 把 MCP OAuth 交给 SDK Integration

**Goal:** bv-agent 只登记 remote MCP，配置直接使用 OpenCode 的 `RemoteConfig`；删除自研 OAuth，授权改走 `sdk.integration.oauth.*`。

**Architecture:** `mcp_servers` 存 `{ name, config }`；每次 Run 前 `sdk.mcp.add` 注入并 `connect`，失败不再拦发送；`sdk.mcp.add` 会自动为 remote 注册 Integration，授权通过 `sdk.integration.oauth.connect/status/complete/cancel` 完成，credential 由 SDK 保存，`mcp.connect` 自动使用。页面只在 `GET /mcp` 面板显示状态和「授权」按钮。

**Tech Stack:** TypeScript 7、Koa、React 19、Vitest 4、`@opencode/sdk` 2.4.1。

**Spec:** 本轮 grilling 的 Q1–Q9。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 只支持 `type: "remote"`。
- 配置格式就是 `sdk.mcp.add` 接受的 `RemoteConfig`，原样存储、原样传入。
- 不接受 `config.oauth.client_secret`（密钥不落盘）。
- 删除自研 OAuth：`src/oauth.ts`、`/oauth/*`、`credentials`/`oauth_states` 的读写、`crypto.ts`、`TOKEN_KEY`。
- 授权缺失/连接失败不再拦发送；只在 `GET /mcp` 显示。
- 聊天、会话、附件、Form 的行为不变。

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run src/mcp.test.ts src/app.test.ts src/host.test.ts playground/src/core/api.test.ts`
- 最后：`pnpm test`

## Task 1: Host 增加 `mcp.add` 与 `integration.*`

**Files:**

- Modify: `src/host.ts`
- Modify: `test/helpers/fake-host.ts`
- Test: `src/host.test.ts`

**Interfaces:**

- Consumes: `sdk.mcp.add` / `sdk.mcp.list` / `sdk.integration.list` / `sdk.integration.oauth.*`。
- Produces:
  ```ts
  type McpConfig = Parameters<Sdk["mcp"]["add"]>[0]["config"];
  type IntegrationSummary = {
    id: string;
    name: string;
    metadata?: Record<string, unknown>;
    methods: { id: string; type: string; label: string }[];
    connections: { type: string; status?: { status: string; message?: string } }[];
  };
  type OAuthAttempt = { attemptID: string; url: string; instructions: string; mode: "auto" | "code" };
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/host.test.ts`

- [ ] **Step 1: 加类型与接口**

```ts
export type McpConfig = Parameters<Sdk["mcp"]["add"]>[0]["config"];

export type IntegrationSummary = {
  id: string;
  name: string;
  metadata?: Record<string, unknown>;
  methods: { id: string; type: string; label: string }[];
  connections: { type: string; status?: { status: string; message?: string } }[];
};

export type OAuthAttempt = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export type Host = {
  // ...
  mcp: {
    add(input: { directory: string; server: string; config: McpConfig }): Promise<void>;
    connect(input: { directory: string; server: string; url: string; token: string }): Promise<McpOutcome>;
    list(directory: string): Promise<{ name: string; status: string }[]>;
  };
  integration: {
    list(directory: string): Promise<IntegrationSummary[]>;
    oauthConnect(input: { directory: string; integrationID: string; methodID: string }): Promise<OAuthAttempt>;
    oauthStatus(input: {
      directory: string;
      integrationID: string;
      attemptID: string;
    }): Promise<{ status: string; message?: string }>;
    oauthComplete(input: {
      directory: string;
      integrationID: string;
      attemptID: string;
      code?: string;
    }): Promise<void>;
    oauthCancel(input: { directory: string; integrationID: string; attemptID: string }): Promise<void>;
  };
  // ...
};
```

Expected: 类型检查通过；`connect` 暂时保留，Task 2 再改。

- [ ] **Step 2: 在 `adaptSdk` 里接线**

```ts
mcp: {
  async add({ directory, server, config }) {
    await sdk.mcp.add({ server, location: { directory }, config });
  },
  // existing connect/list ...
},
integration: {
  async list(directory) {
    const { data } = await sdk.integration.list({ location: { directory } });
    return data.map((entry) => ({
      id: entry.id,
      name: entry.name,
      metadata: entry.metadata,
      methods: entry.methods.map((method) => ({ id: method.id, type: method.type, label: method.label })),
      connections: entry.connections.map((connection) => ({
        type: connection.type,
        ...(connection.status ? { status: connection.status } : {}),
      })),
    }));
  },
  async oauthConnect({ directory, integrationID, methodID }) {
    const { data } = await sdk.integration.oauth.connect({
      integrationID,
      methodID,
      location: { directory },
    });
    return {
      attemptID: data.attemptID,
      url: data.url,
      instructions: data.instructions,
      mode: data.mode,
    };
  },
  async oauthStatus({ directory, integrationID, attemptID }) {
    const { data } = await sdk.integration.oauth.status({
      integrationID,
      attemptID,
      location: { directory },
    });
    return { status: data.status, ...(data.status === "failed" ? { message: data.message } : {}) };
  },
  async oauthComplete({ directory, integrationID, attemptID, code }) {
    await sdk.integration.oauth.complete({
      integrationID,
      attemptID,
      ...(code === undefined ? {} : { code }),
      location: { directory },
    });
  },
  async oauthCancel({ directory, integrationID, attemptID }) {
    await sdk.integration.oauth.cancel({ integrationID, attemptID, location: { directory } });
  },
},
```

Expected: 真实 SDK 的类型接受这些调用；`location` 与 `mcp.add` 一致。

- [ ] **Step 3: 更新假 Host**

```ts
integration: {
  list: async () => options.integrations ?? [],
  oauthConnect: async () => ({ attemptID: "att_1", url: "http://auth/1", instructions: "", mode: "auto" }),
  oauthStatus: async () => ({ status: "pending" }),
  oauthComplete: async () => {},
  oauthCancel: async () => {},
},
mcp: {
  add: async (input) => {
    log.mcpAdds.push(input);
  },
  connect: async (input) => {
    log.connects.push(input);
    return options.mcp?.[input.server] ?? "connected";
  },
  list: async () => options.mcpList ?? [],
},
```

`FakeHostOptions` 加 `integrations?: IntegrationSummary[]`；`log` 加 `mcpAdds: [] as unknown[]`。

Expected: 现有测试仍通过。

- [ ] **Step 4: 跑检查**

```powershell
pnpm typecheck
pnpm vitest run src/host.test.ts
```

Expected: 0 错误，测试通过。

## Task 2: 删掉自研 OAuth，改成 Integration

**Files:**

- Modify: `src/store.ts`、`src/mcp.ts`、`src/workspace.ts`、`src/sessions.ts`
- Modify: `src/app.ts`、`src/server.ts`、`src/config.ts`、`scripts/register-mcp.ts`、`scripts/quickstart.ts`
- Delete: `src/oauth.ts`、`src/crypto.ts`、`src/oauth.test.ts`、`src/crypto.test.ts`（存在则删）
- Test: `src/mcp.test.ts`、`src/integration.test.ts`、`src/app.test.ts`、`test/helpers/e2e-app.ts`

**Interfaces:**

- Consumes: `Host.mcp.add`、`Host.mcp.connect({ directory, server })`、`Host.integration.*`（Task 1）。
- Produces: `McpServer = { name; config }`；`McpAccess.prepare(userId, directory): Promise<void>`；`list(userId): Promise<McpStatus[]>`；`authorize*`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts src/app.test.ts`

- [ ] **Step 1: `store.ts` 改成 `{ name, config }`**

```ts
import { DatabaseSync } from "node:sqlite";

export type McpServer = { name: string; config: Record<string, unknown> & { type: "remote"; url: string } };

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, config_json TEXT);
  `);
  const columns = db.prepare("PRAGMA table_info(mcp_servers)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "config_json")) {
    db.exec("ALTER TABLE mcp_servers ADD COLUMN config_json TEXT");
    db.exec("UPDATE mcp_servers SET config_json = json_object('type', 'remote', 'url', url) WHERE config_json IS NULL");
  }
  const run = (sql: string) => db.prepare(sql);

  return {
    close: () => db.close(),
    addMcpServer: (s: McpServer) =>
      run("INSERT OR REPLACE INTO mcp_servers (name, config_json) VALUES (?, ?)").run(s.name, JSON.stringify(s.config)),
    listMcpServers: (): McpServer[] =>
      run("SELECT name, config_json FROM mcp_servers ORDER BY name")
        .all()
        .map((r) => ({ name: r.name as string, config: JSON.parse(r.config_json as string) as McpServer["config"] })),
  };
}

export type Store = ReturnType<typeof openStore>;
```

删除 `OAuthConfig`、`PendingState`、`credentials`/`oauth_states` 的表和方法。

Expected: 旧库的 `url` 列被回填成 `config_json`。

- [ ] **Step 2: 重写 `mcp.ts`**

```ts
import type { Host, McpConfig } from "./host.ts";
import type { Store } from "./store.ts";

export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  status: string;
};

export type McpAuth = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export function createMcpAccess(deps: {
  host: Pick<Host, "mcp" | "integration">;
  store: Pick<Store, "listMcpServers">;
  directoryOf: (userId: string) => string | undefined;
}) {
  const serverFor = (name: string) => deps.store.listMcpServers().find((entry) => entry.name === name);

  const ensureAdded = async (directory: string, server: { name: string; config: McpConfig }) => {
    await deps.host.mcp.add({ directory, server: server.name, config: server.config });
  };

  const integrationFor = async (directory: string, name: string) => {
    const integrations = await deps.host.integration.list(directory);
    return integrations.find((entry) => entry.metadata?.source === "mcp" && entry.name === name);
  };

  return {
    async prepare(_userId: string, directory: string): Promise<void> {
      for (const server of deps.store.listMcpServers()) {
        try {
          await ensureAdded(directory, server);
          await deps.host.mcp.connect({ directory, server: server.name });
        } catch (err) {
          console.error(`mcp ${server.name} prepare failed:`, err);
        }
      }
    },

    async list(userId: string): Promise<McpStatus[]> {
      const servers = deps.store.listMcpServers();
      if (servers.length === 0) return [];
      const directory = deps.directoryOf(userId);
      if (!directory)
        return servers.map((server) => ({
          name: server.name,
          url: server.config.url,
          oauth: server.config.type === "remote" && (server.config as { oauth?: unknown }).oauth !== false,
          authorized: false,
          status: "idle",
        }));

      const [runtime, integrations] = await Promise.all([
        deps.host.mcp.list(directory).catch(() => []),
        deps.host.integration.list(directory).catch(() => []),
      ]);
      const statusByName = new Map(runtime.map((entry) => [entry.name, entry.status]));
      return servers.map((server) => {
        const oauth = server.config.type === "remote" && (server.config as { oauth?: unknown }).oauth !== false;
        const integration = integrations.find(
          (entry) => entry.metadata?.source === "mcp" && entry.name === server.name,
        );
        const connection = integration?.connections.find((entry) => entry.type === "credential");
        return {
          name: server.name,
          url: server.config.url,
          oauth,
          authorized: !oauth || Boolean(connection && connection.status?.status !== "needs_auth"),
          status: statusByName.get(server.name) ?? "idle",
        };
      });
    },

    async authorize(userId: string, name: string): Promise<McpAuth | undefined> {
      const directory = deps.directoryOf(userId);
      const server = serverFor(name);
      if (!directory || !server) return undefined;
      await ensureAdded(directory, server);
      const integration = await integrationFor(directory, name);
      const method = integration?.methods.find((entry) => entry.type === "oauth");
      if (!integration || !method) return undefined;
      const attempt = await deps.host.integration.oauthConnect({
        directory,
        integrationID: integration.id,
        methodID: method.id,
      });
      return { attemptID: attempt.attemptID, url: attempt.url, instructions: attempt.instructions, mode: attempt.mode };
    },

    async authorizeStatus(userId: string, name: string, attemptID: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return undefined;
      return deps.host.integration.oauthStatus({ directory, integrationID: integration.id, attemptID });
    },

    async authorizeComplete(userId: string, name: string, attemptID: string, code?: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return false;
      await deps.host.integration.oauthComplete({ directory, integrationID: integration.id, attemptID, code });
      return true;
    },

    async authorizeCancel(userId: string, name: string, attemptID: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return;
      await deps.host.integration.oauthCancel({ directory, integrationID: integration.id, attemptID });
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
```

Expected: `prepare` 永不抛错；`list` 不读 `credentials`。

- [ ] **Step 3: 改 `workspace.ts`、`sessions.ts`、`Host.mcp.connect`**

`host.ts` 的 `mcp.connect` 不再需要 `url` / `token`：

```ts
mcp: {
  add(input: { directory: string; server: string; config: McpConfig }): Promise<void>;
  connect(input: { directory: string; server: string }): Promise<McpOutcome>;
  list(directory: string): Promise<{ name: string; status: string }[]>;
};
```

`adaptSdk` 的 `connect`：

```ts
async connect({ directory, server }) {
  const location = { directory };
  await sdk.mcp.connect({ server, location });
  const { data } = await sdk.mcp.list({ location });
  const status = data.find((entry) => entry.name === server)?.status;
  if (status?.status === "connected") return "connected";
  console.error(`mcp ${server} is not connected:`, status);
  return status?.status === "needs_auth" ? "needs-auth" : "unavailable";
}
```

`mcp.ts` 的 `ensureAdded` 里对 config 做一次窄化：

```ts
await deps.host.mcp.add({ directory, server: server.name, config: server.config as McpConfig });
```

`buildWorkspaceConfig`：

```ts
export function buildWorkspaceConfig(servers: McpServer[]) {
  return { mcp: { servers: Object.fromEntries(servers.map((server) => [server.name, server.config])) } };
}
```

`sessions.send` 里删掉结果判断：

```ts
await deps.mcp.prepare(userId, session.location.directory);
```

Expected: `SendResult` 不再有 `auth-required` / `mcp-unavailable`。

- [ ] **Step 4: 删 `src/oauth.ts`、`src/crypto.ts`，清理配置**

```powershell
git rm src/oauth.ts src/crypto.ts
```

- `src/config.ts`：删 `TOKEN_KEY` 行
- `scripts/quickstart.ts`：删 `TOKEN_KEY` 环境变量
- `src/server.ts`：删 `createOAuth` import、`oauth` 变量、`createApp` 的 `oauth`
- `src/app.ts`：删 `oauth` import/deps、`/oauth/:server/start` 和 `/oauth/callback` 路由

Expected: `pnpm typecheck` 通过（`app.test.ts` 还没改，下一步修）。

- [ ] **Step 5: 更新测试**

`src/app.test.ts`：删 `oauth` 依赖和 `notifies the opener` 用例。

`src/mcp.test.ts` 改成：

```ts
it("adds and connects every server without blocking", async () => {
  const fake = createFakeHost();
  const store = { listMcpServers: () => [{ name: "a", config: { type: "remote" as const, url: "http://a" } }] };
  const mcp = createMcpAccess({ host: fake.host, store, directoryOf: () => "/ws" });
  await mcp.prepare("alice", "/ws");
  expect(fake.log.mcpAdds).toEqual([{ directory: "/ws", server: "a", config: { type: "remote", url: "http://a" } }]);
  expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
});

it("finds the integration and starts an OAuth attempt", async () => {
  const fake = createFakeHost({
    integrations: [
      {
        id: "mcp_1",
        name: "a",
        metadata: { source: "mcp" },
        methods: [{ id: "login", type: "oauth", label: "a" }],
        connections: [],
      },
    ],
  });
  const store = { listMcpServers: () => [{ name: "a", config: { type: "remote" as const, url: "http://a" } }] };
  const mcp = createMcpAccess({ host: fake.host, store, directoryOf: () => "/ws" });
  expect(await mcp.authorize("alice", "a")).toEqual({
    attemptID: "att_1",
    url: "http://auth/1",
    instructions: "",
    mode: "auto",
  });
});
```

`src/integration.test.ts`：删掉两个旧 `describe`，改成「真实 SDK 能 add + connect 一个无 OAuth 的 fake MCP」：

```ts
it("adds and connects a fake MCP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bv-int-"));
  const fake = await startFakeMcp();
  try {
    const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
    const store = openStore(":memory:");
    store.addMcpServer({ name: "fake", config: { type: "remote", url: fake.url, oauth: false } });
    const mcp = createMcpAccess({ host, store, directoryOf: () => dir });
    await mcp.prepare("alice", dir);
    expect((await mcp.list("alice")).map((entry) => entry.name)).toContain("fake");
    await host.close();
    store.close();
  } finally {
    await fake.close();
  }
});
```

Expected: `pnpm typecheck`、`pnpm vitest run src/mcp.test.ts src/app.test.ts src/integration.test.ts` 通过。

## Task 3: 授权路由与页面

**Files:**

- Modify: `src/app.ts`、`src/app.test.ts`
- Modify: `playground/src/core/api.ts`、`playground/src/core/api.test.ts`
- Modify: `playground/src/App.tsx`、`playground/vite.config.ts`

**Interfaces:**

- Consumes: `McpAccess.authorize/authorizeStatus/authorizeComplete/authorizeCancel`（Task 2）。
- Produces:
  ```ts
  POST   /mcp/:name/authorize                      -> { attemptID, url, instructions, mode }
  GET    /mcp/:name/authorize/:attemptID           -> { status, message? }
  POST   /mcp/:name/authorize/:attemptID/complete  -> 204
  DELETE /mcp/:name/authorize/:attemptID           -> 204
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run src/app.test.ts playground/src/core/api.test.ts`

- [ ] **Step 1: 加路由**

```ts
const AuthCodeBody = z.object({ code: z.string().optional() });

router.post("/mcp/:name/authorize", auth, async (ctx) => {
  const attempt = await deps.mcp.authorize(ctx.state.userId, ctx.params.name);
  if (!attempt) {
    ctx.status = 404;
    ctx.body = { error: "mcp not found or has no oauth method" };
    return;
  }
  ctx.body = attempt;
});

router.get("/mcp/:name/authorize/:attemptID", auth, async (ctx) => {
  const status = await deps.mcp.authorizeStatus(ctx.state.userId, ctx.params.name, ctx.params.attemptID);
  if (!status) {
    ctx.status = 404;
    ctx.body = { error: "authorization attempt not found" };
    return;
  }
  ctx.body = status;
});

router.post("/mcp/:name/authorize/:attemptID/complete", auth, async (ctx) => {
  const parsed = AuthCodeBody.safeParse(ctx.request.body ?? {});
  if (!parsed.success) {
    ctx.status = 400;
    ctx.body = { error: "invalid body" };
    return;
  }
  const done = await deps.mcp.authorizeComplete(
    ctx.state.userId,
    ctx.params.name,
    ctx.params.attemptID,
    parsed.data.code,
  );
  if (!done) {
    ctx.status = 404;
    ctx.body = { error: "authorization attempt not found" };
    return;
  }
  ctx.status = 204;
});

router.delete("/mcp/:name/authorize/:attemptID", auth, async (ctx) => {
  await deps.mcp.authorizeCancel(ctx.state.userId, ctx.params.name, ctx.params.attemptID);
  ctx.status = 204;
});
```

`AppDeps.mcp` 改成：

```ts
mcp: Pick<McpAccess, "list" | "authorize" | "authorizeStatus" | "authorizeComplete" | "authorizeCancel">;
```

Expected: 旧 `/oauth/*` 已删除，新路由通过 typecheck。

- [ ] **Step 2: 前端 API**

`playground/src/core/api.ts` 删除 `startOAuth`，加：

```ts
export type McpAuthAttempt = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export async function authorizeMcp(name: string): Promise<McpAuthAttempt> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}/authorize`, { method: "POST" });
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function mcpAuthStatus(name: string, attemptID: string): Promise<{ status: string; message?: string }> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}`);
  if (!res.ok) throw await httpError(res);
  return res.json();
}

export async function completeMcpAuth(name: string, attemptID: string, code?: string): Promise<void> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(code === undefined ? {} : { code }),
  });
  if (!res.ok && res.status !== 404) throw await httpError(res);
}

export async function cancelMcpAuth(name: string, attemptID: string): Promise<void> {
  await fetch(`/mcp/${encodeURIComponent(name)}/authorize/${encodeURIComponent(attemptID)}`, { method: "DELETE" });
}
```

Expected: `startOAuth` 不再被任何文件引用。

- [ ] **Step 3: 改 `App.tsx`**

删除 428 的 `authorizing` 卡片和 `showError` 里的设置，换成面板内的授权状态：

```tsx
type AuthAttempt = { attemptID: string; mode: "auto" | "code" };
const [authAttempts, setAuthAttempts] = useState<Record<string, AuthAttempt>>({});
const authTimers = useRef(new Map<string, number>());
const [authCode, setAuthCode] = useState<Record<string, string>>({});

const startAuth = async (name: string) => {
  try {
    const attempt = await authorizeMcp(name);
    setAuthAttempts((prev) => ({ ...prev, [name]: { attemptID: attempt.attemptID, mode: attempt.mode } }));
    window.open(attempt.url, "_blank");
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

useEffect(() => {
  const timers = authTimers.current;
  return () => {
    for (const timer of timers.values()) window.clearInterval(timer);
  };
}, []);
```

面板渲染：

```tsx
{m.oauth && !m.authorized && (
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
```

删除 `authorizing` state、`authorize` 函数（旧的 `window.open(await startOAuth(server))`）、`message` 里的 `oauth-complete` 监听（不再有自研回调页），以及 `send` 里的 `setAuthorizing([])`。

Expected: 页面 typecheck 通过；面板在 `needs_auth` 时显示「授权」。

- [ ] **Step 4: 删 `/oauth` 代理**

`playground/vite.config.ts` 的 proxy 删除 `"/oauth": gateway,`。

- [ ] **Step 5: 测试**

`src/app.test.ts` 的 `mcp` stub 加：

```ts
mcp: {
  list: async () => [],
  authorize: async () => ({ attemptID: "att_1", url: "http://auth/1", instructions: "", mode: "auto" }),
  authorizeStatus: async () => ({ status: "pending" }),
  authorizeComplete: async () => true,
  authorizeCancel: async () => {},
},
```

加一个路由测试：

```ts
it("starts an MCP authorization attempt", async () => {
  await withServer(createApp(deps()), async (base) => {
    const res = await fetch(`${base}/mcp/example/authorize`, {
      method: "POST",
      headers: { cookie: "admin-token=good" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ attemptID: "att_1", mode: "auto" });
  });
});
```

`playground/src/core/api.test.ts`：删 `startOAuth` 用例，加：

```ts
it("posts to the MCP authorize endpoint", async () => {
  let url = "";
  vi.stubGlobal("fetch", async (input: string) => {
    url = input;
    return Response.json({ attemptID: "att_1", url: "http://auth/1", instructions: "", mode: "auto" });
  });
  await expect(authorizeMcp("example")).resolves.toMatchObject({ attemptID: "att_1" });
  expect(url).toBe("/mcp/example/authorize");
});
```

Expected: 两个测试文件通过。

## Task 4: 文档与端到端

**Files:**

- Modify: `CONTEXT.md`
- Create: `docs/adr/0004-mcp-oauth-via-sdk-integration.md`

**Checks:**

- `pnpm test`
- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写 ADR**

```md
# MCP OAuth 交给 SDK Integration

`mcp.add` 一个 remote 时，SDK 会自动为它注册一个 Integration（`integrationID = mcp_<hash(name,url)>`，method 类型 `oauth`）。授权由 `sdk.integration.oauth.connect/status/complete/cancel` 完成，credential 由 SDK 保存，`mcp.connect` 通过 `selectCredential` / `connectProvider` 自动使用。

因此 bv-agent 不再维护自己的 OAuth client：`src/oauth.ts`、`credentials`/`oauth_states` 表、`/oauth/*` 路由、`TOKEN_KEY` 与 `crypto.ts` 全部删除。MCP 配置直接使用 SDK 的 `RemoteConfig`，只拒绝 `client_secret`（密钥不落盘）。

代价：

- 授权行为依赖 SDK 的 Integration 实现，升级 SDK 时要复核 `integration.oauth.*`。
- credential 存在 SDK 自己的存储里，网关无法直接读取或迁移。
- Figma 这类拒绝 DCR 的提供方仍然要求预注册 `client_id`（可以写进 `config.oauth`），SDK 不会绕过这个限制。

本 ADR 取代 `docs/adr/0002-gateway-owns-mcp-oauth-credentials.md` 中「网关持有 credential」的部分。
```

Expected: ADR 文件存在，解释清楚替代关系与代价。

- [ ] **Step 2: 更新 `CONTEXT.md`**

把 `Credential` 与 `授权` 两段改成：

```md
**Credential**：
MCP Server 完成 OAuth 后由 SDK 的 Integration 保存的授权结果。网关只读取其状态，不再持有密文。
_避免_：token、secret

**授权**：
用户在浏览器中同意一次 MCP Server 的 OAuth 请求。由 SDK 的 Integration attempt 管理，网关只负责发起和轮询。
_避免_：登录
```

Expected: 词表不再暗示网关自己存储 credential。

- [ ] **Step 3: 浏览器验证**

先启动测试环境：

```powershell
cd .scratch/example-remote-server
$env:AUTH_MODE="auth_server"; $env:PORT="3001"; $env:BASE_URI="http://localhost:3001"; npx tsx src/index.ts
# 另一个终端
$env:AUTH_MODE="external"; $env:AUTH_SERVER_URL="http://localhost:3001"; npx tsx src/index.ts
```

写隔离库并启动：

```powershell
cd C:\Users\daneding\projects\bv-agent
$env:DATA_DIR=".scratch/mcp-sdk-oauth/data"
New-Item -ItemType Directory -Force $env:DATA_DIR | Out-Null
Set-Content .scratch/mcp-sdk-oauth/servers.json '[{"name":"example","config":{"type":"remote","url":"http://localhost:3232/mcp"}}]'
pnpm register-mcp .scratch/mcp-sdk-oauth/servers.json
$env:GATEWAY_URL="http://127.0.0.1:4400"; pnpm quickstart
```

Playwright：

```js
async (page) => {
  await page.goto("http://localhost:5173");
  await page.waitForTimeout(2500);
  const token = page.getByRole("textbox", { name: "admin-token" });
  if (await token.count()) {
    await token.fill("dev-token");
    await page.getByRole("button", { name: "进入" }).click();
    await page.waitForTimeout(3000);
  }
  await page.getByRole("button", { name: "新建会话" }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("textbox", { name: "输入消息" }).fill("回复两个字：收到");
  await page.getByRole("button", { name: "发送" }).click();
  let replied = false;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1500);
    if ((await page.locator("main").innerText()).includes("收到")) { replied = true; break; }
  }
  const panel = page.locator(".mcp");
  const before = (await panel.innerText()).replace(/\n/g, " | ");
  const authorize = panel.getByRole("button", { name: "授权", exact: true });
  const [popup] = await Promise.all([page.waitForEvent("popup"), authorize.click()]);
  await popup.waitForTimeout(1500);
  const authTitle = await popup.title();
  const link = popup.getByRole("link", { name: "Continue to Authentication" });
  if (await link.count()) await link.click();
  await popup.waitForTimeout(1000);
  const complete = popup.getByRole("button", { name: "Complete Authentication" });
  if (await complete.count()) await complete.click();
  await page.bringToFront();
  let connected = false;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    if ((await panel.innerText()).includes("已连接")) { connected = true; break; }
  }
  return { replied, before, authTitle, connected, after: (await panel.innerText()).replace(/\n/g, " | ") };
}
```

Expected: `replied === true`（未授权也能发送，Q4 C）；`before` 含「example」「授权」；`connected === true`，`after` 含「已连接」。

- [ ] **Step 4: 全量检查**

```powershell
pnpm test
pnpm typecheck
pnpm --filter bv-agent-playground typecheck
```

Expected: 全绿；没有 `src/oauth.ts`、`src/crypto.ts`、`/oauth/*` 的引用。
