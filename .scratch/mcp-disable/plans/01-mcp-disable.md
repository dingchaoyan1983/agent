# 01: MCP 列表的停用/启用与个人 MCP 添加

**Goal:** MCP 面板支持按用户停用/启用、添加个人 remote MCP、删除个人 MCP；全局 MCP 仍由 `register-mcp` 管理。

**Architecture:** 新增 `mcp_user_servers`（个人配置）与 `mcp_user_disabled`（用户停用）。`McpAccess` 合并「全局 + 个人（同名个人优先）」，`prepare`/`list`/`authorize` 都基于合并结果。添加/启用立即 `mcp.add`，停用/删除立即 `mcp.disconnect`。页面在面板末尾提供「+ 添加」内联表单，个人项额外有「删除」。

**Tech Stack:** TypeScript 7、Koa、React 19、Vitest 4、`@opencode/sdk` 2.4.1。

**Spec:** 本轮 grilling 的 Q1–Q8（Q6 选 B，其余按推荐）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 个人 MCP 与用户绑定；全局 MCP 保持只读（只能停用，不能删除）。
- 同名个人 MCP 覆盖全局；重复添加同名个人 MCP 拒绝。
- 添加表单最小字段：名称、URL、「需要 OAuth」开关。
- 不接受 `client_secret`；URL 只允许 http/https。
- 停用/删除立即生效；缺失授权仍不拦发送。
- `CONTEXT.md` 加「停用」；不新增 ADR。

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run src/store.test.ts src/mcp.test.ts src/app.test.ts src/host.test.ts playground/src/core/api.test.ts`
- 最后：`pnpm test`

## Task 1: 存储与 Host

**Files:**

- Modify: `src/store.ts`
- Modify: `src/host.ts`
- Modify: `test/helpers/fake-host.ts`
- Test: `src/store.test.ts`、`src/host.test.ts`

**Interfaces:**

- Produces:
  ```ts
  addUserMcpServer(userId: string, server: McpServer): void;
  listUserMcpServers(userId: string): McpServer[];
  removeUserMcpServer(userId: string, name: string): void;
  setMcpDisabled(userId: string, server: string, disabled: boolean): void;
  listMcpDisabled(userId: string): Set<string>;
  // Host.mcp
  disconnect(input: { directory: string; server: string }): Promise<void>;
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/store.test.ts src/host.test.ts`

- [ ] **Step 1: 加两张表**

```ts
// src/store.ts — 在 CREATE TABLE mcp_servers 后
db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_user_servers (
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    PRIMARY KEY (user_id, name)
  );
  CREATE TABLE IF NOT EXISTS mcp_user_disabled (
    user_id TEXT NOT NULL,
    server TEXT NOT NULL,
    PRIMARY KEY (user_id, server)
  );
`);
```

Expected: 新库自动建表；旧库保留原表。

- [ ] **Step 2: 加 Store 方法**

```ts
addUserMcpServer: (userId: string, server: McpServer) =>
  run("INSERT OR REPLACE INTO mcp_user_servers (user_id, name, config_json) VALUES (?, ?, ?)").run(
    userId,
    server.name,
    JSON.stringify(server.config),
  ),
listUserMcpServers: (userId: string): McpServer[] =>
  run("SELECT name, config_json FROM mcp_user_servers WHERE user_id = ? ORDER BY name")
    .all(userId)
    .map((row) => ({
      name: row.name as string,
      config: JSON.parse(row.config_json as string) as McpServer["config"],
    })),
removeUserMcpServer: (userId: string, name: string) =>
  run("DELETE FROM mcp_user_servers WHERE user_id = ? AND name = ?").run(userId, name),
setMcpDisabled: (userId: string, server: string, disabled: boolean) =>
  disabled
    ? run("INSERT OR REPLACE INTO mcp_user_disabled (user_id, server) VALUES (?, ?)").run(userId, server)
    : run("DELETE FROM mcp_user_disabled WHERE user_id = ? AND server = ?").run(userId, server),
listMcpDisabled: (userId: string): Set<string> =>
  new Set(
    run("SELECT server FROM mcp_user_disabled WHERE user_id = ?")
      .all(userId)
      .map((row) => row.server as string),
  ),
```

Expected: 两个用户各自的个人 MCP 与停用标记互不影响。

- [ ] **Step 3: `Host.mcp.disconnect`**

```ts
// Host 接口
mcp: {
  add(input: { directory: string; server: string; config: McpConfig }): Promise<void>;
  connect(input: { directory: string; server: string }): Promise<McpOutcome>;
  disconnect(input: { directory: string; server: string }): Promise<void>;
  list(directory: string): Promise<{ name: string; status: string }[]>;
};
```

```ts
// adaptSdk
async disconnect({ directory, server }) {
  await sdk.mcp.disconnect({ server, location: { directory } });
},
```

Expected: 不存在或未连接的 server 由调用方 catch。

- [ ] **Step 4: 假 Host 与测试**

`fake-host.ts`：

```ts
mcp: {
  add: async (input) => { log.mcpAdds.push(input); },
  connect: async (input) => { log.connects.push(input); return options.mcp?.[input.server] ?? "connected"; },
  disconnect: async (input) => { log.disconnects.push(input); },
  list: async () => options.mcpList ?? [],
},
```

`log` 加 `disconnects: [] as unknown[]`。

`src/store.test.ts` 加：

```ts
it("keeps personal MCP servers and disable flags per user", () => {
  const store = openStore(":memory:");
  store.addUserMcpServer("alice", { name: "mine", config: { type: "remote", url: "http://a" } });
  store.addUserMcpServer("bob", { name: "mine", config: { type: "remote", url: "http://b" } });
  store.setMcpDisabled("alice", "mine", true);

  expect(store.listUserMcpServers("alice").map((s) => s.config.url)).toEqual(["http://a"]);
  expect(store.listUserMcpServers("bob").map((s) => s.config.url)).toEqual(["http://b"]);
  expect(store.listMcpDisabled("alice")).toEqual(new Set(["mine"]));
  expect(store.listMcpDisabled("bob")).toEqual(new Set());

  store.removeUserMcpServer("alice", "mine");
  expect(store.listUserMcpServers("alice")).toEqual([]);
  store.close();
});
```

`src/host.test.ts` 加：

```ts
it("forwards an MCP disconnect", async () => {
  const { calls, host } = stub();
  await host.mcp.disconnect({ directory: "/ws/alice", server: "s" });
  expect(calls.disconnect).toEqual([{ server: "s", location }]);
});
```

`stub` 的 `mcp` 加 `disconnect`，`calls` 加 `disconnect: [] as any[]`。

Expected: 两个测试通过。

## Task 2: `McpAccess` 的合并、停用与添加/删除

**Files:**

- Modify: `src/mcp.ts`
- Test: `src/mcp.test.ts`

**Interfaces:**

- Consumes: Task 1 的 Store 方法与 `Host.mcp.disconnect`。
- Produces:
  ```ts
  McpStatus.personal: boolean;
  McpStatus.disabled: boolean;
  setDisabled(userId, name, disabled): Promise<boolean>;
  add(userId, { name, url, oauth }): Promise<"ok" | "invalid" | "exists">;
  remove(userId, name): Promise<boolean>;
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 合并「全局 + 个人」**

```ts
const serversFor = (userId: string): McpServer[] => {
  const merged = new Map(deps.store.listMcpServers().map((server) => [server.name, server]));
  for (const server of deps.store.listUserMcpServers(userId)) merged.set(server.name, server);
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
};

const personalFor = (userId: string) =>
  new Set(deps.store.listUserMcpServers(userId).map((server) => server.name));

const serverFor = (userId: string, name: string) => serversFor(userId).find((server) => server.name === name);
```

`deps.store` 扩为：

```ts
store: Pick<
  Store,
  "listMcpServers" | "listUserMcpServers" | "addUserMcpServer" | "removeUserMcpServer" | "setMcpDisabled" | "listMcpDisabled"
>;
```

- [ ] **Step 2: `prepare` / `list` 用合并结果**

`prepare` 的循环改成 `for (const server of serversFor(userId))`，停用判断不变。

`list` 里 `servers` 改成 `serversFor(userId)`，`personal` 用 `personalFor(userId).has(server.name)`；返回对象同时带 `personal` 和 `disabled`。

`authorize` / `authorizeStatus` / `authorizeComplete` / `authorizeCancel` / `setDisabled` 里的 `serverFor(name)` 改成 `serverFor(userId, name)`。

- [ ] **Step 3: `setDisabled`、`add`、`remove`**

```ts
async setDisabled(userId: string, name: string, disabled: boolean): Promise<boolean> {
  const server = serverFor(userId, name);
  if (!server) return false;
  deps.store.setMcpDisabled(userId, name, disabled);
  const directory = deps.directoryOf(userId);
  if (directory) {
    if (disabled) await deps.host.mcp.disconnect({ directory, server: name }).catch(() => {});
    else await ensureAdded(directory, server);
  }
  return true;
}

async add(userId: string, input: { name: string; url: string; oauth: boolean }) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(input.name)) return "invalid" as const;
  const url = URL.canParse(input.url) ? new URL(input.url) : undefined;
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return "invalid" as const;
  if (personalFor(userId).has(input.name)) return "exists" as const;

  const config = {
    type: "remote" as const,
    url: input.url,
    ...(input.oauth ? { oauth: {} } : { oauth: false }),
  };
  deps.store.addUserMcpServer(userId, { name: input.name, config });
  const directory = deps.directoryOf(userId);
  if (directory) {
    try {
      await deps.host.mcp.add({ directory, server: input.name, config: config as McpConfig });
      await deps.host.mcp.connect({ directory, server: input.name });
    } catch (err) {
      console.error(`mcp ${input.name} connect failed:`, err);
    }
  }
  return "ok" as const;
}

async remove(userId: string, name: string): Promise<boolean> {
  if (!personalFor(userId).has(name)) return false;
  deps.store.removeUserMcpServer(userId, name);
  deps.store.setMcpDisabled(userId, name, false);
  const directory = deps.directoryOf(userId);
  if (directory) await deps.host.mcp.disconnect({ directory, server: name }).catch(() => {});
  return true;
}
```

Expected: 个人同名覆盖全局；重复添加返回 `exists`；删除只对个人生效。

- [ ] **Step 4: 测试**

```ts
it("merges personal MCP over the global one", async () => {
  const fake = createFakeHost();
  const mcp = createMcpAccess({
    host: fake.host,
    store: {
      listMcpServers: () => [{ name: "a", config: { type: "remote" as const, url: "http://global" } }],
      listUserMcpServers: () => [{ name: "a", config: { type: "remote" as const, url: "http://personal" } }],
      addUserMcpServer: () => {},
      removeUserMcpServer: () => {},
      setMcpDisabled: () => {},
      listMcpDisabled: () => new Set(),
    },
    directoryOf: () => "/ws",
  });

  const [entry] = await mcp.list("alice");
  expect(entry).toMatchObject({ url: "http://personal", personal: true, disabled: false });
});

it("adds a personal MCP and rejects duplicates", async () => {
  const fake = createFakeHost();
  const added: unknown[] = [];
  const mcp = createMcpAccess({
    host: fake.host,
    store: {
      listMcpServers: () => [],
      listUserMcpServers: () => [],
      addUserMcpServer: (userId: string, server: unknown) => { added.push({ userId, server }); },
      removeUserMcpServer: () => {},
      setMcpDisabled: () => {},
      listMcpDisabled: () => new Set(),
    },
    directoryOf: () => "/ws",
  });

  expect(await mcp.add("alice", { name: "Bad Name", url: "http://a", oauth: true })).toBe("invalid");
  expect(await mcp.add("alice", { name: "mine", url: "ftp://a", oauth: true })).toBe("invalid");
  expect(await mcp.add("alice", { name: "mine", url: "http://a", oauth: true })).toBe("ok");
  expect(added).toHaveLength(1);
  expect(fake.log.mcpAdds).toHaveLength(1);
});
```

Expected: 两个用例通过。

## Task 3: HTTP 路由与面板

**Files:**

- Modify: `src/app.ts`、`src/app.test.ts`
- Modify: `playground/src/core/api.ts`、`playground/src/core/api.test.ts`
- Modify: `playground/src/App.tsx`、`playground/src/styles.css`

**Interfaces:**

- Consumes: `McpAccess.add/remove/setDisabled/list`。
- Produces:
  ```ts
  POST   /mcp                  { name, url, oauth? } -> 201 | 400 | 409
  DELETE /mcp/:name                                 -> 204 | 404
  PATCH  /mcp/:name            { disabled: boolean } -> 204 | 404
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run src/app.test.ts playground/src/core/api.test.ts`

- [ ] **Step 1: 路由**

```ts
const McpAddBody = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  oauth: z.boolean().default(true),
});
const McpDisabledBody = z.object({ disabled: z.boolean() });

router.post("/mcp", auth, async (ctx) => {
  const parsed = McpAddBody.safeParse(ctx.request.body);
  if (!parsed.success) {
    ctx.status = 400;
    ctx.body = { error: "name and url are required" };
    return;
  }
  const result = await deps.mcp.add(ctx.state.userId, parsed.data);
  if (result === "invalid") {
    ctx.status = 400;
    ctx.body = { error: "invalid name or url" };
    return;
  }
  if (result === "exists") {
    ctx.status = 409;
    ctx.body = { error: "mcp already exists" };
    return;
  }
  ctx.status = 201;
});

router.delete("/mcp/:name", auth, async (ctx) => {
  if (!(await deps.mcp.remove(ctx.state.userId, ctx.params.name))) {
    ctx.status = 404;
    ctx.body = { error: "personal mcp not found" };
    return;
  }
  ctx.status = 204;
});

router.patch("/mcp/:name", auth, async (ctx) => {
  const parsed = McpDisabledBody.safeParse(ctx.request.body);
  if (!parsed.success) {
    ctx.status = 400;
    ctx.body = { error: "disabled is required" };
    return;
  }
  if (!(await deps.mcp.setDisabled(ctx.state.userId, ctx.params.name, parsed.data.disabled))) {
    ctx.status = 404;
    ctx.body = { error: "mcp not found" };
    return;
  }
  ctx.status = 204;
});
```

`AppDeps.mcp`：

```ts
mcp: Pick<
  McpAccess,
  | "list" | "authorize" | "authorizeStatus" | "authorizeComplete" | "authorizeCancel"
  | "setDisabled" | "add" | "remove"
>;
```

`app.test.ts` 的 stub 加 `add: async () => "ok"`、`remove: async () => true`、`setDisabled: async () => true`，并加：

```ts
it("adds a personal MCP server", async () => {
  const calls: unknown[] = [];
  const mcp = {
    list: async () => [],
    add: async (userId: string, input: unknown) => { calls.push({ userId, input }); return "ok"; },
  };
  await withServer(createApp(deps({ mcp } as any)), async (base) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { cookie: "admin-token=good", "content-type": "application/json" },
      body: JSON.stringify({ name: "mine", url: "http://a" }),
    });
    expect(res.status).toBe(201);
    expect(calls).toEqual([{ userId: "alice", input: { name: "mine", url: "http://a", oauth: true } }]);
  });
});
```

Expected: 路由与测试通过。

- [ ] **Step 2: 前端 API**

```ts
export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  disabled: boolean;
  personal: boolean;
  status: string;
};

export async function addMcp(input: { name: string; url: string; oauth: boolean }): Promise<void> {
  const res = await fetch("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await httpError(res);
}

export async function deleteMcp(name: string): Promise<void> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw await httpError(res);
}

export async function setMcpDisabled(name: string, disabled: boolean): Promise<void> {
  const res = await fetch(`/mcp/${encodeURIComponent(name)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ disabled }),
  });
  if (!res.ok) throw await httpError(res);
}
```

Expected: 三个函数通过类型检查。

- [ ] **Step 3: 面板**

状态：

```ts
const [adding, setAdding] = useState(false);
const [draft, setDraft] = useState({ name: "", url: "", oauth: true });
```

动作：

```ts
const saveMcp = async () => {
  try {
    await addMcp(draft);
    setAdding(false);
    setDraft({ name: "", url: "", oauth: true });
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

const toggleMcp = async (name: string, disabled: boolean) => {
  try {
    await setMcpDisabled(name, disabled);
    void refreshMcp();
  } catch (err) {
    showError(err);
  }
};
```

面板末尾：

```tsx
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
      <input type="checkbox" checked={draft.oauth} onChange={(e) => setDraft({ ...draft, oauth: e.target.checked })} />
      OAuth
    </label>
    <button type="submit">保存</button>
    <button type="button" onClick={() => setAdding(false)}>取消</button>
  </form>
) : (
  <button type="button" onClick={() => setAdding(true)}>+ 添加</button>
)}
```

每项：

```tsx
{m.oauth && !m.disabled && ( /* 授权 / 重新授权 */ )}
<button type="button" onClick={() => toggleMcp(m.name, !m.disabled)}>
  {m.disabled ? "启用" : "停用"}
</button>
{m.personal && (
  <button type="button" onClick={() => removeMcp(m.name)}>删除</button>
)}
```

`MCP_STATUS` 加 `disabled: "已停用"`；`styles.css` 加 `.mcp-item.disabled { opacity: 0.6; }`。

Expected: 面板可添加、停用、删除；全局项没有「删除」。

- [ ] **Step 4: 跑前端检查**

```powershell
pnpm --filter bv-agent-playground typecheck
pnpm vitest run playground/src/core/api.test.ts
```

Expected: 通过。

## Task 4: 术语与端到端

**Files:**

- Modify: `CONTEXT.md`

**Checks:**

- `pnpm test`
- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: `CONTEXT.md` 加术语**

```md
**停用**：
某个用户把某个 MCP Server 标记为不参与自己的 Run，Agent 看不到它的工具；只影响该用户，可随时启用。
_避免_：关闭、删除
```

Expected: 词表里有「停用」，与「授权」区分。

- [ ] **Step 2: 浏览器验证**

启动 example（internal）与 quickstart（隔离 `DATA_DIR`），见 `.scratch/mcp-sdk-oauth/plans/01-sdk-integration-oauth.md` 的 Task 4。

Playwright：

```js
async (page) => {
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("http://localhost:5173");
  await page.waitForTimeout(2500);
  const token = page.getByRole("textbox", { name: "admin-token" });
  if (await token.count()) {
    await token.fill("dev-token");
    await page.getByRole("button", { name: "进入" }).click();
    await page.waitForTimeout(3000);
  }
  const panel = page.locator(".mcp");

  // 添加个人 MCP
  await panel.getByRole("button", { name: "+ 添加" }).click();
  await panel.getByPlaceholder("name").fill("example2");
  await panel.getByPlaceholder("https://…/mcp").fill("http://localhost:3232/mcp");
  await panel.getByRole("button", { name: "保存" }).click();
  await page.waitForTimeout(2500);
  const afterAdd = (await panel.innerText()).replace(/\n/g, " | ");

  // 停用个人 MCP
  const item = panel.locator(".mcp-item", { hasText: "example2" });
  await item.getByRole("button", { name: "停用" }).click();
  await page.waitForTimeout(2000);
  const afterDisable = (await item.innerText()).replace(/\n/g, " | ");
  const authorizeWhileDisabled = await item.getByRole("button", { name: "重新授权" }).count();

  // 删除个人 MCP
  await item.getByRole("button", { name: "删除" }).click();
  await page.waitForTimeout(2000);
  const afterDelete = (await panel.innerText()).replace(/\n/g, " | ");
  const globalDelete = await panel.locator(".mcp-item", { hasText: "example" }).getByRole("button", { name: "删除" }).count();

  return { afterAdd, afterDisable, authorizeWhileDisabled, afterDelete, globalDelete };
}
```

Expected:

- `afterAdd` 含 `example2`
- `afterDisable` 含「已停用」「启用」
- `authorizeWhileDisabled === 0`
- `afterDelete` 不含 `example2`
- `globalDelete === 0`（全局项的 `example` 没有删除按钮）

- [ ] **Step 3: 全量检查**

```powershell
pnpm test
pnpm typecheck
pnpm --filter bv-agent-playground typecheck
```

Expected: 全绿。
