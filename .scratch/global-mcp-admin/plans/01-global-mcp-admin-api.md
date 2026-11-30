# 01: 全局 MCP 的增删接口

**Goal:** 新增 `POST /admin/mcp` 与 `DELETE /admin/mcp/:name`，让调用方像管理个人 MCP 一样登记和移除全局 MCP；全局 MCP 的变化只改 `store`，靠用户刷新和发送消息时生效。

**Architecture:** 全局 MCP 仍只存放在 `mcp_servers` 表。`McpAccess` 新增 `addGlobal` / `removeGlobal`，和个人 `add` 共用同一个模块级校验函数 `configFor`（名字规则、http/https、`oauth:false` 与元数据地址互斥）。HTTP 层把“解析请求体并把结果映射成状态码”的逻辑抽成一个工厂函数，个人和全局两个添加路由共用。`prepare` 在每次 Run 前多做一步：把运行时里“不在该用户可见列表里”的 MCP 断开，这样被移除的全局 MCP 不会残留。Workspace 里 `opencode.jsonc` 的 `mcp.servers` 快照已被证实不会被 SDK 注册，一并删除。

**Tech Stack:** TypeScript、koa、zod、node:sqlite、vitest。

**Spec:** 对话中已确认的需求（见 Global Constraints）；依据 `CONTEXT.md`（新增术语“管理员”）与 `docs/adr/0003-inject-mcp-per-run-not-via-config-file.md`。

**Ticket:** 无（口头需求）。

**Global Constraints:**

- 路由：`POST /admin/mcp` 返回 201 / 400 / 409；`DELETE /admin/mcp/:name` 返回 204 / 404。两者都仍要求登录（`requireUser`），但**网关不判断管理员身份**，安全由调用方保证。
- 请求体与个人接口一致：`name`、`url`、`oauth`（默认 true）、`auth_server_metadata_url`（可选，空串视为未填）。校验规则完全复用，不新增字段。
- 添加时全局已存在同名项返回 409，不覆盖；要修改就先删后加。
- 增删只改 `store`，不连接、不断开任何现有运行时连接。
- `prepare` 里断开“运行时存在、但不在该用户可见列表里、且状态不是 `disabled`”的 MCP；列表接口失败时忽略，不能阻塞发送。
- 用户的“停用标记”（`mcp_user_disabled`）不清理，避免误伤同名的个人 MCP。
- 同名个人 MCP 仍优先于全局，互不影响。
- playground 不改，`GET /mcp` 响应结构不变。
- 删除 Workspace 的 `opencode.jsonc` 快照：`provision` 不再写这个文件，`createWorkspaces` 不再依赖 `store`；已存在的旧文件不清理。
- `register-mcp.ts` 保留不动（复杂配置，如请求头、`client_id`，仍走它）。
- 不擅自 commit：全部任务完成后先给用户 review。

**风险（已由用户接受）:** `/admin/mcp` 没有权限检查，任何持有 `Admin-Token` 的登录用户都能删除全局 MCP，或添加一个所有用户的 Agent 都会调用的服务。

**Checks:** `pnpm typecheck`；`pnpm test`（根目录）。

## Task 1: store 支持删除全局 MCP

**Files:**

- Modify: `src/store.ts:36-48`
- Test: `src/store.test.ts`

**Interfaces:**

- Produces: `store.removeMcpServer(name: string): void`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/store.test.ts`

- [ ] **Step 1: 写失败的测试**

在 `src/store.test.ts` 里已有用例之后加（沿用该文件的 `openStore(":memory:")` 写法）：

```ts
  it("removes a global MCP server by name", () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "a", config: { type: "remote", url: "http://a" } });
    store.addMcpServer({ name: "b", config: { type: "remote", url: "http://b" } });

    store.removeMcpServer("a");
    store.removeMcpServer("missing");

    expect(store.listMcpServers().map((server) => server.name)).toEqual(["b"]);
    store.close();
  });
```

Expected: 红，`store.removeMcpServer is not a function`（`pnpm typecheck` 也会报类型错误）。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/store.test.ts
```

Expected: 仅新用例失败。

- [ ] **Step 3: 最小实现**

在 `addMcpServer` 之后加：

```ts
    removeMcpServer: (name: string) => {
      run("DELETE FROM mcp_servers WHERE name = ?").run(name);
    },
```

Expected: 删除不存在的名字不报错。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/store.test.ts
pnpm typecheck
```

Expected: 通过。

## Task 2: `McpAccess` 的全局增删，并共用校验

**Files:**

- Modify: `src/mcp.ts`（模块级 `isHttpUrl` 附近、`createMcpAccess` 的 `store` 类型、`add`）
- Test: `src/mcp.test.ts`

**Interfaces:**

- Consumes: Task 1 的 `store.removeMcpServer`；现有 `store.addMcpServer`、`store.listMcpServers`
- Produces:
  - `type McpAddInput = { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string }`（导出）
  - `McpAccess.addGlobal(input: McpAddInput): Promise<"ok" | "invalid" | "exists">`
  - `McpAccess.removeGlobal(name: string): boolean`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 补测试替身并写失败的测试**

`src/mcp.test.ts` 的 `storeStub` 里补两个新成员（否则类型检查会失败）：

```ts
const storeStub = (over: Partial<StoreStub> = {}): StoreStub => ({
  listMcpServers: () => [],
  addMcpServer: () => {},
  removeMcpServer: () => {},
  listUserMcpServers: () => [],
  addUserMcpServer: () => {},
  removeUserMcpServer: () => {},
  setMcpDisabled: () => {},
  listMcpDisabled: () => new Set<string>(),
  ...over,
});
```

在 `stores auth_server_metadata_url…` 用例之后加：

```ts
  it("adds and removes a global MCP in the store only", async () => {
    const fake = createFakeHost();
    const stored: McpServer[] = [];
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => stored,
        addMcpServer: (value: McpServer) => {
          stored.push(value);
        },
        removeMcpServer: (name: string) => {
          stored.splice(stored.findIndex((entry) => entry.name === name), 1);
        },
      }),
    );
    const base = { name: "shared", url: "http://s", oauth: true };

    expect(await mcp.addGlobal({ ...base, name: "Bad Name" })).toBe("invalid");
    expect(await mcp.addGlobal({ ...base, url: "ftp://s" })).toBe("invalid");
    expect(await mcp.addGlobal({ ...base, oauth: false, auth_server_metadata_url: "http://m" })).toBe("invalid");
    expect(stored).toEqual([]);

    expect(await mcp.addGlobal({ ...base, auth_server_metadata_url: "http://m/x" })).toBe("ok");
    expect(stored).toEqual([
      { name: "shared", config: { type: "remote", url: "http://s", oauth: { auth_server_metadata_url: "http://m/x" } } },
    ]);
    expect(await mcp.addGlobal(base)).toBe("exists");

    expect(mcp.removeGlobal("missing")).toBe(false);
    expect(mcp.removeGlobal("shared")).toBe(true);
    expect(stored).toEqual([]);

    expect(fake.log.mcpAdds).toEqual([]);
    expect(fake.log.disconnects).toEqual([]);
  });
```

Expected: 红，`mcp.addGlobal is not a function`。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 仅新用例失败，原有用例保持通过。

- [ ] **Step 3: 最小实现**

`src/mcp.ts`：把 `isHttpUrl` 下面加上共用的类型和校验函数，让个人 `add` 也走它：

```ts
export type McpAddInput = { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string };

/** The config for a new MCP server, or undefined when the input is invalid. */
const configFor = (input: McpAddInput) => {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(input.name)) return undefined;
  if (!isHttpUrl(input.url)) return undefined;
  const metadataUrl = input.auth_server_metadata_url;
  if (metadataUrl !== undefined && (!input.oauth || !isHttpUrl(metadataUrl))) return undefined;
  return {
    type: "remote" as const,
    url: input.url,
    ...(input.oauth
      ? { oauth: metadataUrl ? { auth_server_metadata_url: metadataUrl } : {} }
      : { oauth: false }),
  };
};
```

`createMcpAccess` 的 `store: Pick<Store, …>` 联合里加 `"addMcpServer"` 和 `"removeMcpServer"`。

个人 `add` 改成（其余的 `store.addUserMcpServer`、`host.mcp.add/connect` 不变）：

```ts
    async add(userId: string, input: McpAddInput) {
      const config = configFor(input);
      if (!config) return "invalid" as const;
      if (viewFor(userId).personal.has(input.name)) return "exists" as const;

      deps.store.addUserMcpServer(userId, { name: input.name, config });
```

并在 `add` 之后加：

```ts
    async addGlobal(input: McpAddInput) {
      const config = configFor(input);
      if (!config) return "invalid" as const;
      if (deps.store.listMcpServers().some((server) => server.name === input.name)) return "exists" as const;
      deps.store.addMcpServer({ name: input.name, config });
      return "ok" as const;
    },

    removeGlobal(name: string): boolean {
      if (!deps.store.listMcpServers().some((server) => server.name === name)) return false;
      deps.store.removeMcpServer(name);
      return true;
    },
```

Expected: 个人 `add` 的行为与之前完全一致（先判 invalid，再判 exists）。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/mcp.test.ts
pnpm typecheck
```

Expected: 通过，包括之前所有 `add` 用例。

## Task 3: `prepare` 断开不再可见的 MCP

**Files:**

- Modify: `src/mcp.ts`（`prepare`）
- Test: `src/mcp.test.ts`

**Interfaces:**

- Consumes: `deps.host.mcp.list(directory): Promise<{ name: string; status: string }[]>`、`disconnectQuietly`
- Produces: `prepare(userId, directory)` 额外保证：运行时里不在可见列表且状态不是 `disabled` 的 MCP 被断开

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 写失败的测试**

```ts
  it("disconnects runtime servers that are no longer visible to this user", async () => {
    const fake = createFakeHost({
      mcpList: [
        { name: "a", status: "connected" },
        { name: "gone", status: "connected" },
        { name: "gone-already", status: "disabled" },
      ],
    });
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    await mcp.prepare("alice", "/ws");

    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "gone" }]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });
```

Expected: 红，`disconnects` 为空数组。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 仅新用例失败。

- [ ] **Step 3: 最小实现**

`prepare` 开头（`disabled` 之后、原有 `for` 之前）改成：

```ts
    async prepare(userId: string, directory: string): Promise<void> {
      const disabled = deps.store.listMcpDisabled(userId);
      const servers = viewFor(userId).servers;
      const visible = new Set(servers.map((server) => server.name));
      const runtime = await deps.host.mcp.list(directory).catch(() => []);
      for (const entry of runtime) {
        if (!visible.has(entry.name) && entry.status !== "disabled") await disconnectQuietly(directory, entry.name);
      }
      for (const server of servers) {
```

即把原来的 `for (const server of viewFor(userId).servers)` 换成遍历 `servers`，循环体不变。

Expected: 列表接口失败时 `.catch(() => [])` 兜底，`prepare` 其余行为不变。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/mcp.test.ts
pnpm typecheck
```

Expected: 通过。

- [ ] **Step 5: 用真实 SDK 验证“断开后状态是 `disabled`”这个假设**

单元测试用的是替身，这条假设（断开后 `mcp.list` 的状态变成 `disabled`，否则每次发送都会重复断开）必须在真实 SDK 上确认。写临时脚本 `.scratch/reconcile-spike.ts`（该目录被忽略，验证完删除）：

```ts
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { createMcpAccess } from "../src/mcp.ts";

const dir = await mkdtemp(join(tmpdir(), "reconcile-"));
const host = await createHost({ databasePath: join(dir, "s.db"), isolatedHome: join(dir, "home"), providers });
const store = {
  listMcpServers: () => [],
  addMcpServer() {},
  removeMcpServer() {},
  listUserMcpServers: () => [],
  addUserMcpServer() {},
  removeUserMcpServer() {},
  setMcpDisabled() {},
  listMcpDisabled: () => new Set<string>(),
};
const mcp = createMcpAccess({ host, store, directoryOf: () => dir });
const statuses = async () => Object.fromEntries((await host.mcp.list(dir)).map((entry) => [entry.name, entry.status]));

await host.mcp.add({ directory: dir, server: "gone", config: { type: "remote", url: "http://127.0.0.1:9/mcp" } });
await host.mcp.connect({ directory: dir, server: "gone" });
console.log("before prepare:", await statuses());
await mcp.prepare("alice", dir);
console.log("after prepare :", await statuses());
process.exit(0);
```

```bash
npx tsx .scratch/reconcile-spike.ts 2>&1 | Select-String -Pattern "prepare"
```

Expected: `before prepare: { gone: 'failed' }`（连接失败）；`after prepare : { gone: 'disabled' }`。若断开后不是 `disabled`，**停下并向用户提出计划修订**（需要换一个“已处理”的判定，否则每次发送都会重复断开）。验证完删除该脚本。

## Task 4: HTTP 路由 `/admin/mcp`

**Files:**

- Modify: `src/app.ts`（`AppDeps.mcp` 的 `Pick`、`POST /mcp` 路由、新路由）
- Test: `src/app.test.ts`

**Interfaces:**

- Consumes: Task 2 的 `McpAccess.addGlobal` / `removeGlobal`
- Produces: `POST /admin/mcp`（201 / 400 / 409）、`DELETE /admin/mcp/:name`（204 / 404），均要求登录

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 写失败的测试**

在 `adds a personal MCP server` 相关用例之后加：

```ts
  it("adds and removes a global MCP server through /admin/mcp", async () => {
    let result: "ok" | "invalid" | "exists" = "ok";
    let removed = true;
    const calls: unknown[] = [];
    const mcp = {
      list: async () => [],
      addGlobal: async (input: unknown) => {
        calls.push(input);
        return result;
      },
      removeGlobal: (name: string) => {
        calls.push(name);
        return removed;
      },
    };
    const headers = { cookie: "admin-token=good", "content-type": "application/json" };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const post = (body: unknown) =>
        fetch(`${base}/admin/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
      const del = (name: string) => fetch(`${base}/admin/mcp/${name}`, { method: "DELETE", headers });

      expect((await post({ name: "shared", url: "http://s", auth_server_metadata_url: "http://m" })).status).toBe(201);
      expect(calls).toEqual([{ name: "shared", url: "http://s", oauth: true, auth_server_metadata_url: "http://m" }]);

      result = "exists";
      expect((await post({ name: "shared", url: "http://s" })).status).toBe(409);
      result = "invalid";
      expect((await post({ name: "shared", url: "ftp://s" })).status).toBe(400);
      expect((await post({ name: "shared" })).status).toBe(400);

      expect((await del("shared")).status).toBe(204);
      removed = false;
      expect((await del("shared")).status).toBe(404);
    });
  });

  it("requires a login for /admin/mcp", async () => {
    await withServer(createApp(deps()), async (base) => {
      const post = await fetch(`${base}/admin/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "shared", url: "http://s" }),
      });
      const del = await fetch(`${base}/admin/mcp/shared`, { method: "DELETE" });
      expect([post.status, del.status]).toEqual([401, 401]);
    });
  });
```

Expected: 红，两个路由都是 404。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 仅这两个新用例失败。

- [ ] **Step 3: 最小实现**

`AppDeps.mcp` 的 `Pick` 联合里加 `| "addGlobal" | "removeGlobal"`。

把现有的 `router.post("/mcp", …)` 处理函数抽成工厂，再注册两个路由（`Context` 已在文件顶部导入；`McpAddInput` 从 `./mcp.ts` 导入类型）：

```ts
  const mcpAddRoute =
    (add: (ctx: Context, input: z.infer<typeof McpAddBody>) => Promise<"ok" | "invalid" | "exists">) =>
    async (ctx: Context) => {
      const parsed = McpAddBody.safeParse(ctx.request.body);
      if (!parsed.success) {
        ctx.status = 400;
        ctx.body = { error: "name and url are required" };
        return;
      }
      const result = await add(ctx, parsed.data);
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
    };

  router.post("/mcp", auth, mcpAddRoute((ctx, input) => deps.mcp.add(ctx.state.userId, input)));
  router.post("/admin/mcp", auth, mcpAddRoute((_ctx, input) => deps.mcp.addGlobal(input)));
```

在个人 `DELETE /mcp/:name` 之后加：

```ts
  router.delete("/admin/mcp/:name", auth, async (ctx) => {
    if (!deps.mcp.removeGlobal(ctx.params.name)) {
      ctx.status = 404;
      ctx.body = { error: "global mcp not found" };
      return;
    }
    ctx.status = 204;
  });
```

若 `z.infer` 与 `McpAddInput` 类型不兼容（`auth_server_metadata_url` 的 `string | undefined`），以类型检查为准调整，不改行为。

Expected: 个人 `POST /mcp` 的行为与错误文案保持不变。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/app.test.ts
pnpm typecheck
```

Expected: 通过，包括原来的 `adds a personal MCP server` 等用例。

## Task 5: 删除 Workspace 里的 `mcp.servers` 快照

**Files:**

- Modify: `src/workspace.ts:1-6,38-66`
- Modify: `src/server.ts:26-30`
- Modify: `test/helpers/e2e-app.ts:64`
- Modify: `test/tool-visibility.e2e.test.ts:37`
- Modify: `scripts/spike-gates.ts:6,18`
- Modify: `docs/adr/0003-inject-mcp-per-run-not-via-config-file.md`
- Test: `src/workspace.test.ts`

**Interfaces:**

- Produces: `createWorkspaces(deps: { rootDir: string; skillsDir: string })`（不再接收 `store`）；`buildWorkspaceConfig` 删除；`provision` 不再写 `opencode.jsonc`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/workspace.test.ts`

- [ ] **Step 1: 写失败的测试**

把 `src/workspace.test.ts` 里 `writes every MCP server into the workspace config` 用例换成（顶部从 `node:fs` 加 `existsSync` 的导入，并去掉不再用的 `openStore` 与 `readFile`）：

```ts
  it("syncs skills into the workspace and writes no MCP config", async () => {
    const ws = createWorkspaces({ rootDir: join(root, "users"), skillsDir });

    const { directory } = await ws.provision("alice");

    expect(existsSync(join(directory, "opencode.jsonc"))).toBe(false);
    expect(await readdir(join(directory, ".agents", "skills"))).toEqual(["demo"]);
    expect(ws.directoryFor("alice")).toBe(directory);
    expect(ws.existingDirectoryFor("alice")).toBe(directory);
  });
```

同文件 `reports no existing directory before provisioning` 用例里去掉 `store` 的创建、传参和 `store.close()`。

Expected: 红：`opencode.jsonc` 仍被写出；类型检查也会因 `createWorkspaces` 不接受缺省 `store` 而报错。

- [ ] **Step 2: 确认红**

```bash
pnpm vitest run src/workspace.test.ts
pnpm typecheck
```

Expected: 新用例失败。

- [ ] **Step 3: 最小实现**

`src/workspace.ts`：删掉 `buildWorkspaceConfig`、`provision` 里的 `writeFile(… opencode.jsonc …)` 整段，`createWorkspaces` 的参数改为 `{ rootDir: string; skillsDir: string }`，清理不再使用的导入（`writeFile`、`McpServer`、`Store`）：

```ts
import { cp, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
```

调用方同步去掉 `store`：

- `src/server.ts`：`createWorkspaces({ rootDir: join(dataDir, "users"), skillsDir: "skills" })`
- `test/helpers/e2e-app.ts`：`createWorkspaces({ rootDir: join(root, "users"), skillsDir })`
- `test/tool-visibility.e2e.test.ts`：`createWorkspaces({ rootDir: join(root, "users"), skillsDir })`；该文件里若 `store` 只服务于此，则一并去掉创建与关闭，其余用途保持不变。
- `scripts/spike-gates.ts`：删掉第 6 行的 `buildWorkspaceConfig` 导入和第 18 行写 `opencode.jsonc` 的那一句。

`docs/adr/0003-…md` 把“`opencode.jsonc` 只保留工具禁用列表”改成“Workspace 不再生成 `opencode.jsonc`（工具禁用列表在全局配置里）”。

Expected: 其余逻辑不变，Skill 同步照旧。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/workspace.test.ts
pnpm typecheck
```

Expected: 通过，`grep` 不再有 `buildWorkspaceConfig` 的引用。

## Task 6: 全量测试与真实服务验证

**Files:**

- 不改文件（验证完删除 `.scratch/reconcile-spike.ts`）。

**Checks:**

- `pnpm typecheck`
- `pnpm test`

- [ ] **Step 1: 全量检查**

```bash
pnpm typecheck
pnpm test
```

Expected: 无类型错误；全部通过（改动前基线 254 通过、6 跳过，本批新增约 5 个用例）。

- [ ] **Step 2: 重启网关使新代码生效**

结束监听 4400、5173、9100 的进程树，再用 `background: true` 在仓库根目录执行：

```powershell
$env:GATEWAY_URL="http://127.0.0.1:4400"; $env:DATA_DIR=".scratch/mcp-disable/data"; pnpm quickstart
```

Expected: 带 `Cookie: admin-token=dev-token` 的 `GET /mcp` 返回 200。

- [ ] **Step 3: 对真实网关验证全局增删**

```powershell
$h = @("-H","Cookie: admin-token=dev-token","-H","Content-Type: application/json")
curl.exe -s -o NUL -w "ADD g1 -> %{http_code}`n" -X POST @h -d '{\"name\":\"gshared\",\"url\":\"http://localhost:3232/mcp\",\"oauth\":true}' http://127.0.0.1:4400/admin/mcp
curl.exe -s -H "Cookie: admin-token=dev-token" http://127.0.0.1:4400/mcp | ConvertFrom-Json | Select-Object -ExpandProperty data | Where-Object name -eq gshared | Format-Table name,personal,status
curl.exe -s -o NUL -w "ADD dup -> %{http_code}`n" -X POST @h -d '{\"name\":\"gshared\",\"url\":\"http://localhost:3232/mcp\"}' http://127.0.0.1:4400/admin/mcp
curl.exe -s -o NUL -w "ADD bad -> %{http_code}`n" -X POST @h -d '{\"name\":\"Bad Name\",\"url\":\"http://x\"}' http://127.0.0.1:4400/admin/mcp
curl.exe -s -o NUL -w "NO COOKIE -> %{http_code}`n" -X POST -H "Content-Type: application/json" -d '{\"name\":\"z\",\"url\":\"http://x\"}' http://127.0.0.1:4400/admin/mcp
curl.exe -s -o NUL -w "DELETE g1 -> %{http_code}`n" -X DELETE -H "Cookie: admin-token=dev-token" http://127.0.0.1:4400/admin/mcp/gshared
curl.exe -s -o NUL -w "DELETE again -> %{http_code}`n" -X DELETE -H "Cookie: admin-token=dev-token" http://127.0.0.1:4400/admin/mcp/gshared
curl.exe -s -H "Cookie: admin-token=dev-token" http://127.0.0.1:4400/mcp | ConvertFrom-Json | Select-Object -ExpandProperty data | Where-Object name -eq gshared | Measure-Object | Select-Object -ExpandProperty Count
```

Expected: `ADD g1 -> 201`；列表里出现 `gshared`，`personal` 为 `False`；`ADD dup -> 409`；`ADD bad -> 400`；`NO COOKIE -> 401`；`DELETE g1 -> 204`；`DELETE again -> 404`；最后一行计数为 `0`。

- [ ] **Step 4: 清理**

删除 `.scratch/reconcile-spike.ts`，确认 `gshared` 已不在列表里，`git status --short` 只包含本计划涉及的文件（`CONTEXT.md`、ADR 0003、`src/…`、`test/…`、`scripts/spike-gates.ts`）。

浏览器验证：跳过。本批没有界面改动，所有行为都是接口和数据层，由单元测试、真实 SDK 脚本和上面的 `curl` 验证覆盖。

## 已知风险与未验证

- `/admin/mcp` 没有权限检查（用户已接受），调用方负责保证只有管理员能访问。
- `prepare` 的“断开不可见的 MCP”依赖“断开后 `mcp.list` 状态为 `disabled`”这一假设，Task 3 Step 5 用真实 SDK 验证；若不成立需修订计划。
- 删除全局 MCP 后，其他用户的运行时连接要等他们下一次发送消息才会断开；在此之前 Agent 仍可能调用到它的工具。
- 已存在的 Workspace 里旧的 `opencode.jsonc` 不会被清理，无害。
- 同名的“停用标记”不清理，被移除的全局 MCP 若以后重新添加，之前停用过的用户仍会看到它被停用。
