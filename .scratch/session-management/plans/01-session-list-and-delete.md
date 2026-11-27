# 01: 查询与删除会话的 API

**Goal:** 新增两个网关接口：列出当前用户的会话（标题由 SDK 自动生成），以及删除会话；同时去掉冗余的 `sessions` 与 `workspaces` 表，授权改为按 Workspace 目录校验，工具白名单移到全局配置。

**Architecture:** `Host.sessions` 增加 `list`、`get`、`remove`，创建会话不再传 `title`，由 SDK 的 `SessionTitle` 在首条消息后自动命名。网关不再保存会话或 Workspace 映射：目录用 `join(DATA_DIR, "users", userId)` 现算，目录存在即视为已初始化；操作会话前用 `session.get` 读取 `location.directory` 与用户目录比较。`DISABLED_TOOLS` 从 Workspace 配置移到主机隔离目录的全局配置，Workspace 配置只保留 MCP。

**Tech Stack:** Koa、node:sqlite、OpenCode SDK、TypeScript、Vitest。

**Spec:** 本轮 grill 的结论 Q1–Q17。Q3、Q8、Q11、Q12、Q15 被"SDK 自动标题"取代；Q13、Q14、Q17 决定删除两张表并移动工具白名单。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 只做网关 API，不改 playground（Q1）。
- 列表：`GET /sessions`，参数 `limit`（默认 20，上限 200）、`cursor`、`search`、`archived`（默认 `false`）。返回 `{ data: [{ id, title, createdAt, updatedAt, archived? }], cursor }`（Q6、Q7）。
- 归属：由用户 Workspace 目录决定。列表直接按目录查询；其它操作先用 `session.get` 读 `location.directory` 比较（Q13 A）。同一目录下的会话都视为该用户的会话。
- 初始化：目录存在即视为已初始化；`directoryOf` 在目录不存在时返回 `undefined`，`sessions.create` 仍报"请先初始化 Workspace"。
- 标题：创建不传 `title`，由 SDK 自动生成（Q15 A）；列表里为空时显示 `未命名`。存量 `chat` 标题不改名。
- 工具白名单：`DISABLED_TOOLS` 写入全局配置（`host.ts` 的 `isolate`），Workspace 配置只保留 MCP（Q17 A）。
- 删除：不属于当前用户、或会话已不存在返回 204 且不触碰 Host；当前用户但 Run 正在运行返回 409；Host 删除成功返回 204；其它错误 502（Q4、Q5、Q10）。
- 列表不返回运行中状态（Q9）。
- `sessions` 与 `workspaces` 表、以及 `saveSession`、`sessionOwner`、`getWorkspace`、`saveWorkspace` 全部删除（Q13 A、Q14 A、Q17 A）。
- 不新增依赖；`pnpm` 命令通过 `npx --yes pnpm@12.23.0` 执行。
- `CONTEXT.md` 不改，不写 ADR。

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 vitest run src/host.test.ts src/workspace.test.ts src/sessions.test.ts src/store.test.ts src/app.test.ts`
- `npx --yes pnpm@12.23.0 test`（全量）

---

## Task 1: Host 的全局工具配置与会话操作

**Files:**

- Modify: `src/host.ts`
- Modify: `test/helpers/fake-host.ts`
- Test: `src/host.test.ts`

**Interfaces:**

- Consumes: SDK 的 `session.list`、`session.get`、`session.remove`、`sessions.create`
- Produces:
  - `HostOptions.tools?: string[]`
  - `type SessionSummary = { id: string; title?: string; location: { directory: string }; time: { created: number; updated: number }; archived?: number }`
  - `type SessionPage = { data: SessionSummary[]; cursor: { previous?: string; next?: string } }`
  - `type SessionQuery = { limit?: number; order?: "asc" | "desc"; search?: string; archived?: boolean; cursor?: string }`
  - `Host.sessions.create(input: { directory: string; title?: string; model: {...} }): Promise<{ id: string }>`
  - `Host.sessions.list(input: { directory: string } & SessionQuery): Promise<SessionPage>`
  - `Host.sessions.get(sessionId: string): Promise<SessionSummary>`
  - `Host.sessions.remove(sessionId: string): Promise<void>`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/host.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 写失败的测试**

在 `src/host.test.ts` 的 `stub()` 中给 `calls` 增加 `sessionList`、`sessionGet`、`sessionRemove`，并在 `session` 命名空间中增加：

```ts
      list: async (input: any) => {
        calls.sessionList.push(input);
        return sessionPage;
      },
      get: async (input: any) => {
        calls.sessionGet.push(input);
        return sessionPage.data[0];
      },
      remove: async (input: any) => {
        calls.sessionRemove.push(input);
      },
```

在常量区增加：

```ts
const sessionPage = {
  data: [{ id: "ses_1", title: "会话", location: { directory: "/ws/alice" }, time: { created: 1, updated: 2 } }],
  cursor: {},
};
```

在 `adaptSdk` 组末尾追加：

```ts
  it("creates a session without a title so the SDK can name it", async () => {
    const { calls, host } = stub();
    await host.sessions.create({ directory: "/ws/alice", model: { providerID: "p", id: "m" } });
    expect(calls.create).toEqual([{ location, title: undefined, model: { providerID: "p", id: "m" } }]);
  });

  it("lists sessions scoped to the directory and forwards the filters", async () => {
    const { calls, host } = stub();
    expect(await host.sessions.list({ directory: "/ws/alice", limit: 20, order: "desc", archived: false })).toBe(sessionPage);
    expect(calls.sessionList).toEqual([
      { directory: "/ws/alice", limit: 20, order: "desc", search: undefined, archived: false, cursor: undefined },
    ]);
  });

  it("maps get and remove to the SDK session calls", async () => {
    const { calls, host } = stub();
    expect((await host.sessions.get("ses_1")).location.directory).toBe("/ws/alice");
    await host.sessions.remove("ses_1");
    expect(calls.sessionGet).toEqual([{ sessionID: "ses_1" }]);
    expect(calls.sessionRemove).toEqual([{ sessionID: "ses_1" }]);
  });
```

Expected: 方法不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/host.test.ts
```

Expected: 失败原因是方法不存在。

- [ ] **Step 3: 实现全局工具配置**

在 `HostOptions` 中增加 `tools?: string[]`，把 `isolate` 改为：

```ts
async function isolate(home: string, providers: Record<string, unknown>, tools: string[] = []) {
  const configDir = join(home, ".config", "opencode");
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(configDir, "opencode.jsonc"),
    JSON.stringify({ providers, tools: Object.fromEntries(tools.map((tool) => [tool, false])) }, null, 2),
  );
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  process.env.APPDATA = join(home, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(home, "AppData", "Local");
}
```

在 `createSdk` 中改为 `await isolate(options.isolatedHome, options.providers ?? {}, options.tools ?? []);`。

Expected: 全局配置包含 `tools`。

- [ ] **Step 4: 实现会话类型与适配**

新增类型（同 Interfaces），把 `Host.sessions.create` 的 `title` 改为可选，并在 `sessions` 中增加 `list` / `get` / `remove`：

```ts
      async list({ directory, ...query }) {
        return (await sdk.session.list({
          directory,
          limit: query.limit,
          order: query.order,
          search: query.search,
          archived: query.archived,
          cursor: query.cursor,
        })) as SessionPage;
      },
      async get(sessionId) {
        return (await sdk.session.get({ sessionID: sessionId })) as SessionSummary;
      },
      async remove(sessionId) {
        await sdk.session.remove({ sessionID: sessionId });
      },
```

Expected: 用例通过。

- [ ] **Step 5: 扩展假 Host**

在 `FakeHostOptions` 中增加 `sessions?: unknown[]`、`session?: { id: string; title?: string; location: { directory: string } } | "missing"`、`failRemove?: boolean`；在 `log` 中增加 `sessionList`、`sessionGet`、`removes`；在 `host.sessions` 中增加：

```ts
      list: async (input) => {
        log.sessionList.push(input);
        return { data: (options.sessions ?? []) as any[], cursor: {} };
      },
      get: async (sessionId) => {
        log.sessionGet.push(sessionId);
        if (options.session === "missing") {
          const err = new Error("Session not found");
          err.name = "SessionNotFoundError";
          throw err;
        }
        return (options.session ?? {
          id: sessionId,
          location: { directory: "/ws/alice" },
          time: { created: 1, updated: 1 },
        }) as any;
      },
      remove: async (sessionId) => {
        if (options.failRemove) throw new Error("remove boom");
        log.removes.push(sessionId);
      },
```

Expected: 现有测试通过。

- [ ] **Step 6: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/host.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 通过。

> 浏览器验证：纯适配层，单元测试已覆盖；全局配置在 Task 6 的冒烟中检查。

---

## Task 2: Workspace 目录现算与工具白名单上移

**Files:**

- Modify: `src/workspace.ts`
- Modify: `src/workspace.test.ts`
- Modify: `src/server.ts`
- Modify: `test/helpers/e2e-app.ts`

**Interfaces:**

- Consumes: `store.listMcpServers`；`HostOptions.tools`（Task 1）
- Produces:
  - `createWorkspaces({ store, rootDir, skillsDir }).directoryFor(userId: string): string`
  - `buildWorkspaceConfig(servers)` 只返回 `{ mcp: { servers } }`
  - `server.ts` 的 `directoryOf(userId)` 在目录存在时返回路径，否则 `undefined`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/workspace.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 写失败的测试**

把 `src/workspace.test.ts` 第一个用例改为：

```ts
  it("writes only public MCP servers, copies skills, and keeps tools out of the workspace", async () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "public", url: "http://p", oauth: null });
    store.addMcpServer({
      name: "secure",
      url: "http://s",
      oauth: { authorizationUrl: "http://a", tokenUrl: "http://t", clientId: "c" },
    });
    const ws = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });

    const { directory } = await ws.provision("alice");

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(Object.keys(config.mcp.servers)).toEqual(["public"]);
    expect(config.tools).toBeUndefined();
    expect(await readdir(join(directory, ".agents", "skills"))).toEqual(["demo"]);
    expect(ws.directoryFor("alice")).toBe(directory);
    store.close();
  });
```

Expected: `directoryFor` 不存在、`config.tools` 仍存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/workspace.test.ts
```

Expected: 断言失败。

- [ ] **Step 3: 修改 `src/workspace.ts`**

`buildWorkspaceConfig` 改为：

```ts
export function buildWorkspaceConfig(servers: McpServer[]) {
  return {
    mcp: {
      servers: Object.fromEntries(
        servers.filter((s) => s.oauth === null).map((s) => [s.name, { type: "remote", url: s.url }]),
      ),
    },
  };
}
```

`createWorkspaces` 改为：

```ts
export function createWorkspaces(deps: { store: Pick<Store, "listMcpServers">; rootDir: string; skillsDir: string }) {
  const directoryFor = (userId: string) => {
    if (!isSafeUserId(userId)) throw new Error("非法的用户 ID");
    return join(deps.rootDir, userId);
  };

  return {
    directoryFor,

    async provision(userId: string): Promise<{ directory: string }> {
      const directory = directoryFor(userId);
      await mkdir(directory, { recursive: true });

      await writeFile(
        join(directory, "opencode.jsonc"),
        JSON.stringify(buildWorkspaceConfig(deps.store.listMcpServers()), null, 2),
      );

      const entries = await readdir(deps.skillsDir, { withFileTypes: true });
      const dirs = entries.filter((e) => e.isDirectory());
      await mkdir(join(directory, ".agents", "skills"), { recursive: true });
      await Promise.all(
        dirs.map((e) =>
          cp(join(deps.skillsDir, e.name), join(directory, ".agents", "skills", e.name), { recursive: true, force: true }),
        ),
      );
      return { directory };
    },
  };
}
```

Expected: 测试通过。

- [ ] **Step 4: 更新 `src/server.ts`**

导入 `node:fs` 的 `existsSync` 与 `DISABLED_TOOLS`，把 `createHost` 的入参加上 `tools: DISABLED_TOOLS`，并把 `directoryOf` 改为：

```ts
const directoryOf = (userId: string) => {
  const directory = workspaces.directoryFor(userId);
  return existsSync(directory) ? directory : undefined;
};
```

`createWorkspaces` 的调用保持不变（仍传 `store`）。

Expected: `pnpm typecheck` 通过。

- [ ] **Step 5: 更新 `test/helpers/e2e-app.ts`**

同样导入 `existsSync` 与 `DISABLED_TOOLS`，`createHost` 加上 `tools: DISABLED_TOOLS`，并把 `directoryOf` 改为：

```ts
    directoryOf: (userId) => {
      const directory = workspaces.directoryFor(userId);
      return existsSync(directory) ? directory : undefined;
    },
```

Expected: E2E 代码可编译。

- [ ] **Step 6: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/workspace.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 通过。

> 浏览器验证：无 UI 变化；全局配置内容在 Task 6 的冒烟中检查。

---

## Task 3: 目录授权、列表与删除

**Files:**

- Modify: `src/sessions.ts`
- Modify: `src/sessions.test.ts`

**Interfaces:**

- Consumes: `Host.sessions.get` / `list` / `remove` / `create`（Task 1）；`directoryOf`（Task 2）
- Produces:
  - `createSessions(deps)` 不再接收 `store`
  - `Sessions.list(userId, query): Promise<{ kind: "ok"; page: { data: {...}[]; cursor } }>`
  - `Sessions.remove(userId, sessionId): Promise<{ kind: "done" } | { kind: "busy" }>`
  - `create` 不再传 `title`、不再写 `saveSession`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/sessions.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 调整测试脚手架**

删除 `fakeStore`，把 `makeSessions` 改为：

```ts
const makeSessions = (
  fake: FakeHost,
  over: { mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: fake.host,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: fake.host }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });
```

把"创建会话"的用例改为：

```ts
describe("create", () => {
  it("creates the Session in the user's Workspace", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    expect(await sessions.create("alice")).toBe("ses_1");
    expect(fake.log.created).toEqual([{ directory: "/ws/alice", model: { providerID: "p", id: "m" } }]);
  });
});
```

新增一个辅助，用于表示"他人会话"：

```ts
const foreign = () => createFakeHost({ session: { id: "ses_1", location: { directory: "/ws/bob" } } });
```

把 send / history / interrupt 里三处 `store: { sessionOwner: () => "bob" }` 改为使用 `foreign()`。

Expected: 现有用例通过。

- [ ] **Step 2: 写失败的行为测试**

在 `src/sessions.test.ts` 末尾追加：

```ts
describe("list", () => {
  it("lists the Workspace's sessions and falls back for an untitled one", async () => {
    const fake = createFakeHost({
      sessions: [
        { id: "ses_1", title: "杭州周末行程规划", time: { created: 1, updated: 2 } },
        { id: "ses_2", time: { created: 3, updated: 4 } },
      ],
    });
    expect(await makeSessions(fake).list("alice", { limit: 20, order: "desc" })).toEqual({
      kind: "ok",
      page: {
        data: [
          { id: "ses_1", title: "杭州周末行程规划", createdAt: 1, updatedAt: 2 },
          { id: "ses_2", title: "未命名", createdAt: 3, updatedAt: 4 },
        ],
        cursor: {},
      },
    });
    expect(fake.log.sessionList).toEqual([{ directory: "/ws/alice", limit: 20, order: "desc" }]);
  });

  it("returns an empty page without a Workspace, without querying the host", async () => {
    const fake = createFakeHost();
    const sessions = createSessions({
      host: fake.host,
      mcp: { prepare: async () => ready },
      forms: createForms({ host: fake.host }),
      model: { providerID: "p", id: "m" },
      directoryOf: () => undefined,
    });
    expect(await sessions.list("alice", {})).toEqual({ kind: "ok", page: { data: [], cursor: {} } });
    expect(fake.log.sessionList).toEqual([]);
  });
});

describe("remove", () => {
  it("deletes the host session for the owner", async () => {
    const fake = createFakeHost();
    expect(await makeSessions(fake).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(fake.log.removes).toEqual(["ses_1"]);
  });

  it("treats another user's session or a missing one as already gone", async () => {
    const other = foreign();
    expect(await makeSessions(other).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(other.log.removes).toEqual([]);

    const missing = createFakeHost({ session: "missing" });
    expect(await makeSessions(missing).remove("alice", "ses_1")).toEqual({ kind: "done" });
    expect(missing.log.removes).toEqual([]);
  });

  it("refuses to delete a session with a running Run", async () => {
    const fake = createFakeHost();
    const sessions = makeSessions(fake);
    const open = sseOf(await sessions.send("alice", "ses_1", "hi", new AbortController().signal));
    expect(await sessions.remove("alice", "ses_1")).toEqual({ kind: "busy" });
    expect(fake.log.removes).toEqual([]);
    fake.emit(done);
    fake.end();
    await collect(open.body);
  });

  it("keeps other host failures visible", async () => {
    const broken = createFakeHost({ failRemove: true });
    await expect(makeSessions(broken).remove("alice", "ses_1")).rejects.toThrow("remove boom");
  });
});
```

Expected: `sessions.list` / `sessions.remove` 不存在，测试失败（红）。

- [ ] **Step 3: 实现**

在 `src/sessions.ts` 中删除 `Store` 导入与 `store` 依赖，加入：

```ts
const sessionMissing = (err: unknown) =>
  (err as { name?: string })?.name?.includes("SessionNotFound") || String(err).includes("SessionNotFound");
```

在 `createSessions` 内部定义：

```ts
  const owned = async (userId: string, sessionId: string) => {
    const directory = deps.directoryOf(userId);
    if (!directory) return undefined;
    try {
      const session = await deps.host.sessions.get(sessionId);
      return session.location.directory === directory ? session : undefined;
    } catch (err) {
      if (sessionMissing(err)) return undefined;
      throw err;
    }
  };
```

`create` 改为：

```ts
    async create(userId: string): Promise<string> {
      const directory = deps.directoryOf(userId);
      if (!directory) throw new Error("请先初始化 Workspace");
      const session = await deps.host.sessions.create({ directory, model: deps.model });
      return session.id;
    },
```

`send`、`history`、`interrupt` 的归属判断改为：

```ts
      if (!(await owned(userId, sessionId))) return { kind: "not-found" };
```

返回对象末尾加入：

```ts
    async list(userId: string, query: SessionQuery) {
      const directory = deps.directoryOf(userId);
      if (!directory) return { kind: "ok" as const, page: { data: [], cursor: {} } };
      const page = await deps.host.sessions.list({ directory, ...query });
      const data = page.data.map((s) => ({
        id: s.id,
        title: s.title ?? "未命名",
        createdAt: s.time.created,
        updatedAt: s.time.updated,
        archived: s.archived,
      }));
      return { kind: "ok" as const, page: { data, cursor: page.cursor } };
    },

    async remove(userId: string, sessionId: string) {
      if (!(await owned(userId, sessionId))) return { kind: "done" as const };
      if (runningSessions.has(sessionId)) return { kind: "busy" as const };
      try {
        await deps.host.sessions.remove(sessionId);
      } catch (err) {
        if (!sessionMissing(err)) throw err;
      }
      return { kind: "done" as const };
    },
```

Expected: 用例转绿。

- [ ] **Step 4: 运行聚焦测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/sessions.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 全部通过；若 `server.ts` / `e2e-app.ts` 仍传 `store`，按类型错误提示删除。

> 浏览器验证：模块行为由单测覆盖；HTTP 行为在 Task 5 与冒烟中验证。

---

## Task 4: 删除 `sessions` 与 `workspaces` 表

**Files:**

- Modify: `src/store.ts`
- Modify: `src/store.test.ts`

**Interfaces:**

- Consumes: 无
- Produces: `openStore` 只保留 MCP Server、Credential、OAuth state；不再导出 `getWorkspace`、`saveWorkspace`、`saveSession`、`sessionOwner`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/store.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 替换 store 测试**

把现有的 sessions 用例替换为：

```ts
describe("legacy table removal", () => {
  it("drops legacy sessions and workspaces tables on open", () => {
    const path = join(tmpdir(), `bv-store-${randomUUID()}.db`);
    const legacy = new DatabaseSync(path);
    legacy.exec("CREATE TABLE sessions (session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL)");
    legacy.exec("CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, directory TEXT NOT NULL)");
    legacy.prepare("INSERT INTO workspaces (user_id, directory) VALUES (?, ?)").run("alice", "/ws/alice");
    legacy.close();

    const store = openStore(path);
    store.addMcpServer({ name: "plain", url: "http://a", oauth: null });
    expect(store.listMcpServers().map((s) => s.name)).toEqual(["plain"]);
    store.close();

    const raw = new DatabaseSync(path);
    const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    raw.close();
    expect(tables.map((t) => t.name).filter((n) => n === "sessions" || n === "workspaces")).toEqual([]);
  });
});
```

顶部导入改为：

```ts
import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "./store.ts";
```

Expected: 旧表仍在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/store.test.ts
```

Expected: 断言失败。

- [ ] **Step 3: 实现**

在 `src/store.ts` 的建表语句中删除 `sessions` 与 `workspaces` 两行，并加入：

```ts
  db.exec("DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS workspaces;");
```

删除返回对象中的 `getWorkspace`、`saveWorkspace`、`saveSession`、`sessionOwner`。

Expected: 测试通过，`pnpm typecheck` 通过。

- [ ] **Step 4: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/store.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 通过。

> 浏览器验证：纯数据层，单元测试已覆盖，跳过。

---

## Task 5: 列表与删除的 HTTP 路由

**Files:**

- Modify: `src/app.ts`
- Modify: `src/app.test.ts`

**Interfaces:**

- Consumes: `Sessions.list` / `Sessions.remove`（Task 3）
- Produces: `GET /sessions?limit=&cursor=&search=&archived=`、`DELETE /sessions/:id`

**Checks:**

- `npx --yes pnpm@12.23.0 vitest run src/app.test.ts`
- `npx --yes pnpm@12.23.0 typecheck`

- [ ] **Step 1: 扩展 stub 并写失败的测试**

在 `src/app.test.ts` 的 `sessionsStub` 中增加：

```ts
  list: async () => ({ kind: "ok", page: { data: [], cursor: {} } }),
  remove: async () => ({ kind: "done" }),
```

在文件末尾追加：

```ts
describe("session list and delete routes", () => {
  const cookie = { cookie: "admin-token=good" };

  it("lists the user's sessions with defaults", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      list: async (...args: unknown[]) => (calls.push(args), { kind: "ok", page: { data: [], cursor: {} } }),
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions`, { headers: cookie });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: [], cursor: {} });
      expect(calls).toEqual([["alice", { limit: 20, cursor: undefined, search: undefined, archived: undefined }]]);
    });
  });

  it("clamps limit and parses search and archived", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({
      list: async (...args: unknown[]) => (calls.push(args), { kind: "ok", page: { data: [], cursor: {} } }),
    });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      await fetch(`${base}/sessions?limit=500&search=abc&archived=true&cursor=c1`, { headers: cookie });
      expect(calls).toEqual([["alice", { limit: 200, cursor: "c1", search: "abc", archived: true }]]);
    });
  });

  it("deletes a session and returns 204", async () => {
    const calls: unknown[][] = [];
    const sessions = sessionsStub({ remove: async (...args: unknown[]) => (calls.push(args), { kind: "done" }) });
    await withServer(createApp(deps({ sessions } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1"]]);
    });
  });

  it("maps a busy session to 409 and a host failure to 502", async () => {
    const busy = sessionsStub({ remove: async () => ({ kind: "busy" }) });
    await withServer(createApp(deps({ sessions: busy } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "session is busy" });
    });

    const broken = sessionsStub({ remove: async () => { throw new Error("boom"); } });
    await withServer(createApp(deps({ sessions: broken } as any)), async (base) => {
      const res = await fetch(`${base}/sessions/ses_1`, { method: "DELETE", headers: cookie });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "delete failed" });
    });
  });
});
```

Expected: 路由不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
npx --yes pnpm@12.23.0 vitest run src/app.test.ts
```

Expected: 404。

- [ ] **Step 3: 增加类型与路由**

在 `deps.sessions` 类型中追加：

```ts
    list(
      userId: string,
      query: { limit?: number; cursor?: string; search?: string; archived?: boolean },
    ): Promise<{ kind: "ok"; page: unknown }>;
    remove(userId: string, sessionId: string): Promise<{ kind: "done" } | { kind: "busy" }>;
```

在 `POST /sessions` 之后加入：

```ts
  router.get("/sessions", auth, async (ctx) => {
    const limit = Number(ctx.query.limit);
    const result = await deps.sessions.list(ctx.state.userId, {
      limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 20,
      cursor: typeof ctx.query.cursor === "string" ? ctx.query.cursor : undefined,
      search: typeof ctx.query.search === "string" ? ctx.query.search : undefined,
      archived: ctx.query.archived === "true" ? true : ctx.query.archived === "false" ? false : undefined,
    });
    ctx.body = result.page;
  });

  router.delete("/sessions/:id", auth, async (ctx) => {
    try {
      const result = await deps.sessions.remove(ctx.state.userId, ctx.params.id);
      if (result.kind === "busy") {
        ctx.status = 409;
        ctx.body = { error: "session is busy" };
        return;
      }
      ctx.status = 204;
    } catch (err) {
      console.error("delete session failed:", err);
      ctx.status = 502;
      ctx.body = { error: "delete failed" };
    }
  });
```

Expected: 用例通过。

- [ ] **Step 4: 运行测试与类型检查**

```bash
npx --yes pnpm@12.23.0 vitest run src/app.test.ts
npx --yes pnpm@12.23.0 typecheck
```

Expected: 全部通过。

> 浏览器验证：纯 HTTP 接口，curl 冒烟覆盖，无需浏览器。

---

## Task 6: 全量检查与接口冒烟

**Files:**

- Modify: `.scratch/session-management/plans/01-session-list-and-delete.md`（末尾追加"冒烟记录"）

**Interfaces:**

- Consumes: Task 1–5 的全部产物
- Produces: 通过的全量检查与冒烟记录

**Checks:**

- `npx --yes pnpm@12.23.0 typecheck`
- `npx --yes pnpm@12.23.0 test`
- `git diff --check`

- [ ] **Step 1: 运行全部自动检查**

```bash
npx --yes pnpm@12.23.0 typecheck
npx --yes pnpm@12.23.0 test
git diff --check
```

Expected: 全部通过；E2E 默认跳过。

- [ ] **Step 2: 重启网关**

```powershell
$env:BACKEND_ME_URL="http://127.0.0.1:9100/me"; $env:PUBLIC_BASE_URL="http://localhost:4400"
$env:TOKEN_KEY="00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
$env:MODEL_PROVIDER="dmxapi"; $env:MODEL_ID="deepseek-v4.1-flash-1017"
$env:DATA_DIR="C:\Users\daneding\AppData\Local\Temp\opencode\bv-data"
npx --yes pnpm@12.23.0 dev
```

Expected: `bv-agent listening on http://127.0.0.1:4400`。

- [ ] **Step 3: 检查配置分工**

```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4400/workspace" -Headers @{ "Cookie" = "admin-token=test-token" } | Out-Null
Get-Content "C:\Users\daneding\AppData\Local\Temp\opencode\bv-data\host-home\.config\opencode\opencode.jsonc" | Select-String -Pattern '"bash"|"tools"'
Get-Content "C:\Users\daneding\AppData\Local\Temp\opencode\bv-data\users\alice\opencode.jsonc" | Select-String -Pattern '"tools"|"mcp"'
```

Expected: 全局配置含 `"tools"` 且 `"bash": false`；Workspace 配置含 `"mcp"`、**不含** `"tools"`。

- [ ] **Step 4: 创建两个会话，给第一个发消息**

```powershell
$h = @{ "Cookie" = "admin-token=test-token" }
$a = (Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4400/sessions" -Headers $h).sessionId
$b = (Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4400/sessions" -Headers $h).sessionId
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4400/sessions/$a/messages" -Headers $h -ContentType "application/json" -Body '{"text":"帮我规划一个周末去杭州的行程"}' | Out-Null
Start-Sleep -Seconds 5
```

Expected: 请求在终止事件后结束。

- [ ] **Step 5: 列表与自动标题**

```powershell
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4400/sessions" -Headers $h | ConvertTo-Json -Depth 5
```

Expected: `$a` 的 `title` 由 SDK 自动生成（如"杭州周末行程规划"）；`$b` 为 `未命名`。若 `$a` 仍为 `未命名`，等几秒重试。

- [ ] **Step 6: 删除、幂等与不存在**

```powershell
Invoke-WebRequest -Method Delete -Uri "http://127.0.0.1:4400/sessions/$b" -Headers $h | Select-Object StatusCode
Invoke-WebRequest -Method Delete -Uri "http://127.0.0.1:4400/sessions/$b" -Headers $h | Select-Object StatusCode
Invoke-WebRequest -Method Delete -Uri "http://127.0.0.1:4400/sessions/ses_x" -Headers $h | Select-Object StatusCode
Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:4400/sessions" -Headers $h | ConvertTo-Json -Depth 5
```

Expected: 三次都是 204；列表中不再有 `$b`。

- [ ] **Step 7: 运行中删除返回 409**

```powershell
$job = Start-Job { param($id) Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:4400/sessions/$id/messages" -Headers @{ "Cookie" = "admin-token=test-token" } -ContentType "application/json" -Body '{"text":"请写一篇 3000 字的长文，主题是山脉。"}' | Out-Null } -ArgumentList $a
Start-Sleep -Seconds 2
try { Invoke-WebRequest -Method Delete -Uri "http://127.0.0.1:4400/sessions/$a" -Headers $h | Select-Object StatusCode } catch { "status=" + $_.Exception.Response.StatusCode.value__ }
Stop-Job $job; Remove-Job $job -Force
```

Expected: `status=409`。

- [ ] **Step 8: 目录即初始化信号**

```powershell
$dir = "C:\Users\daneding\AppData\Local\Temp\opencode\bv-data\users\alice"
Rename-Item $dir "alice.bak"
try { Invoke-WebRequest -Method Post -Uri "http://127.0.0.1:4400/sessions" -Headers $h | Select-Object StatusCode } catch { "status=" + $_.Exception.Response.StatusCode.value__ }
Rename-Item "$dir.bak" "alice"
```

Expected: 目录不存在时创建会话返回 5xx（`请先初始化 Workspace`）；目录恢复后正常。若 Windows 拒绝重命名目录（文件被占用），跳过此步并在记录中说明。

- [ ] **Step 9: 记录结果**

在本文件末尾追加"冒烟记录"，逐项写明实际结果。

---

## 设计决策映射

| 决策 | 落地位置 |
| ---- | ---- |
| Q1 只做 API | 不修改 playground |
| Q2 归属（目录） | Task 3 `owned()`：`session.get` + 目录比较 |
| Q4 运行中删除 409 | Task 3 `runningSessions`、Task 5 映射 |
| Q5 删除幂等 | Task 3 未拥有或不存在直接 done |
| Q6 精简响应 | Task 3 `list` 映射 |
| Q7 查询参数 | Task 5 解析与上限 |
| Q9 无运行状态 | 响应无 busy |
| Q10 Host 失败 | Task 3 仅吞 `SessionNotFound`，Task 5 502 |
| Q13 A 删 `sessions` 表 | Task 3、Task 4 |
| Q14/Q17 A 删 `workspaces` 表 | Task 2 目录现算、Task 4 删表 |
| Q15 A SDK 自动标题 | Task 1 创建不传标题，Task 6 验证 |
| Q17 A 工具白名单上移 | Task 1 `isolate`、Task 2 server/e2e、Task 6 验证 |

**被取代的决策：** Q3、Q8、Q11、Q12（标题与数据库过滤）。

## 假设与未决问题

- **假设 1：** SDK 自动标题在首条消息后异步生成，列表可能短暂显示"未命名"。
- **假设 2：** 删除两张表是一次性迁移；会话数据仍由 SDK 保存在各 Workspace。
- **假设 3：** 工具白名单是全局策略；所有用户都只应使用对话能力。
- **假设 4：** 运行状态是进程内的 `runningSessions`，与单实例前提一致。
- **假设 5：** 用户目录是唯一租户边界，同一目录下的会话都视为该用户的会话。
- **未决问题：** 无。

---

请审阅最终版计划。确认后回复"批准"，我再进入第三阶段执行，并在批次提交前做审查。

---

## 冒烟记录

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 全局/Workspace 配置分工 | 通过 | 全局 `opencode.jsonc` 含 `"tools": { "bash": false }`；Workspace 只有 `mcp` |
| 自动标题 | 通过 | 无标题创建，发送 "plan a weekend trip to Hangzhou" 后标题变为 "Weekend trip to Hangzhou" |
| 列表 | 通过 | `{ data: [{ id, title, createdAt, updatedAt }], cursor }`，时间为毫秒数 |
| 删除幂等 | 通过 | 删除两次均 204；不存在的 `ses_x` 也 204；列表中消失 |
| 运行中删除 | 通过 | 409 `{ error: "session is busy" }` |
| 目录即初始化信号 | 未在浏览器复现 | Windows 拒绝重命名被 SDK 占用的目录；改为单测覆盖：`sessions.create` 在 `directoryOf` 为空时抛"请先初始化 Workspace" |
| SSE 流式 | 通过（浏览器） | playground 发送"请只回复：好"正常收到回复；Node 脚本的终态判断两次写错（先误匹配 `started`，后遇到工具调用等待），不是网关问题 |

**执行中的额外观察：**

- 首次用 PowerShell 调接口时 `Invoke-RestMethod` 不带 cookie、`curl -d` 丢引号，均导致 401/400；改用 Node 脚本与浏览器后正常。这些是客户端问题。
- 模型对"plan a weekend trip"选择了调用工具并等待输入，60 秒后被客户端断开记为 interrupted；标题仍在运行成功后生成。
- 旧 `DATA_DIR` 中的遗留 Run 曾让网关进程表现为无输出；重启并使用干净的 `DATA_DIR` 后正常。该现象与本次改动无关。

## 审查后的修正

- **`archived` 默认值**：`GET /sessions` 缺省现在显式传 `false`；SDK 缺省会包含归档会话。
- **归档时间取自 `time.archived`**：`SessionSummary` 原来读顶层 `archived`，永远为空；改为 `time.archived` 并有单测。
- **空标题兜底**：`title: s.title || "未命名"`，空字符串也兜底。
- **删除幂等不依赖错误字符串**：删除抛错后复查会话是否仍存在；仍在则抛出（502），已消失则视为成功。
- **跨进程运行状态**：除进程内 `runningSessions` 外，删除前用 `session.time.busy`/`idle` 判断，避免网关重启后把运行中的会话删掉。冒烟中 SDK 的 `Failed to drain Session` 与此相关。
- **无效游标**：`GET /sessions` 捕获 `InvalidCursorError` 返回 400。
- **目录检查下沉**：`createWorkspaces` 新增 `existingDirectoryFor`，`server.ts` 与 e2e helper 共用，删掉重复的 `existsSync` 逻辑。
