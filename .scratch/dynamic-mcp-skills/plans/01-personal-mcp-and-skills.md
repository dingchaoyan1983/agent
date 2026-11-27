# 01: 用户自管的个人 MCP Server 与个人 Skill，落库并立即生效

**Goal:** 让每个用户通过 HTTP 接口增删改自己的 MCP Server 与 Skill，数据落入 `node:sqlite`，由库字段生成配置并同步到其 Workspace，使下一次 Run（Skill 在 `PUT/DELETE` 返回时）即生效。

**Architecture:**

- 库是权威数据：新增 `user_mcp_servers`、`user_skills` 两张表，和现有 `mcp_servers` 与仓库 `skills/` 目录（全局）叠加，同名时个人优先。
- **MCP**（ADR-0003）：每次 Run 前，`createMcpAccess.prepare` 把"全局 ∪ 个人"全部用 `mcp.add` + `connect` 注入内存。`opencode.jsonc` 只保留工具禁用列表。网关在内存里记住每个 Workspace 已注入的名字，不再需要的用 `mcp.remove` 移除。只有全局 OAuth 的失败会阻断 Run，其余失败只记日志并跳过。
- **Skill**：`workspaces.sync(userId)` 把 `.agents/skills/` 镜像为"全局 ∪ 个人"（只写有变化的文件，先写临时文件再 rename，多余目录删除），按用户串行。有变化时轮询 `host.skills.list` 直到 SDK 的文件监听器重扫完成（最多 3 秒）。
- 触发点：`PUT/DELETE /skills` 返回前同步一次；`sessions.send` 在 `mcp.prepare` 之前同步一次作为兜底。
- 新模块 `personal.ts` 负责校验（名称、大小、数量、请求头、URL 防 SSRF）、加密请求头、落库、触发同步；`app.ts` 只做路由。
- 新增 6 个端点（由现有 `requireUser` 按 Cookie 识别用户，路径里不带 userId）：`GET /mcp-servers`、`PUT|DELETE /mcp-servers/:name`、`GET /skills`、`PUT|DELETE /skills/:name`。

**Tech Stack:** TypeScript（Node 24，`node:sqlite`，`node:dns`）、Koa、zod、Vitest（`pnpm`）；真实 `@opencode/sdk` 2.4.1 用于 E2E。

**Spec:** 对话中 grilling 的全部决定（19 项）；`CONTEXT.md`（已更新：全局/个人 MCP Server 与 Skill、**同步**）；`docs/adr/0003-inject-mcp-per-run-not-via-config-file.md`。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 术语用 `CONTEXT.md`：Workspace、Skill、MCP Server（全局 / 个人）、Credential、接入、**同步**。
- 认证沿用 `requireUser`（Cookie `admin-token`），不新增任何认证机制；每个端点只读写 `ctx.state.userId` 自己的数据。
- 个人 MCP Server 只能是 `remote`，URL 必须 `https`，解析后拒绝私网、回环、链路本地、多播和保留地址；不做域名白名单。允许无认证或静态请求头；请求头值用 `TOKEN_KEY` 经 `crypto.ts` 加密落库；`GET` 不回显请求头值，只返回 `{ name, url, headerNames }`。
- 个人 MCP 名称 `^[A-Za-z0-9_-]{1,64}$`；每用户 ≤ 20 个；请求头 ≤ 20 个，名称 `^[A-Za-z0-9-]{1,64}$`，值 ≤ 4096 字符且不含换行。（"每用户 ≤ 20 个 MCP"与请求头限制是计划中补充的防滥用边界，对话里未单独确认。）
- 个人 Skill 只收单文件 `SKILL.md`：名称 `^[a-z0-9-]{1,64}$`，frontmatter `name` 必须与路径名称一致，≤ 64KB，每用户 ≤ 50 个。
- 同名时个人优先；个人项删除后，被它覆盖的全局项重新生效。
- 失败语义：只有**全局 OAuth** MCP Server 的失败（缺 Credential、`needs-auth`、`unavailable`）阻断 Run（428 / 502，与现状一致）。全局非 OAuth 与个人 MCP 不可用时只 `console.error` 并跳过。`PUT /mcp-servers/:name` 保存后做一次连通性检查，返回 `{ status }`，保存本身仍成功；用户没有 Workspace 时 `status` 为 `"unchecked"`。
- 有 Run 在进行时允许修改：当前 Run 不被打断，下一次 Run 起生效。
- `.agents/skills/` 完全由网关管理，同步后等于"全局 ∪ 个人"。
- 不使用 `sdk.location.reload()`（会清空所有 `mcp.add`）；不把个人 MCP 写进 `opencode.jsonc`。
- 范围外：多节点部署、迁移 MySQL（store 沿用同步风格）、Skill 附带文件、个人 MCP 的 OAuth。
- 已知限制（计划内接受）：① `mcp.add` 只在 OpenCode 进程内存里，重启后下一次 Run 重新注入；② URL 校验与 SDK 实际连接之间有 DNS rebinding 窗口，PUT 与每次 Run 前各校验一次以缩小，不能消除；③ `sdk.mcp.*` 写方法在 2.4.1 已 deprecated，升级 SDK 时迁到 `sdk.experimental.mcp.*`；④ 个人 MCP 连不上时每次 Run 前的串行 `connect` 会拖慢 Run 启动，不加超时；⑤ Windows 上 SDK 文件监听对 rename 替换的反应未验证，由最后的 E2E 验证。

**Precondition:** 工作区在提交 `9b1e382` 之上，且有未提交改动：`src/app.ts`、`src/app.test.ts`、`src/config.ts`、`src/config.test.ts`、`src/server.ts`、`Dockerfile`、`.dockerignore`（用户自己的工作），以及本次已写的 `CONTEXT.md`、`docs/adr/0003-*.md`。本计划在这些文件的当前内容上叠加修改，不回退它们；提交时要把本功能的改动与上述无关改动分开。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; pnpm vitest run test/personal.e2e.test.ts test/tool-visibility.e2e.test.ts test/token-persistence.e2e.test.ts`（`tool-visibility` 还需 `MODEL_PROVIDER='dmxapi'`、`MODEL_ID='deepseek-v4.1-flash-1017'`，与既有批次一致）

---

## Task 1: 存储：个人 MCP 与个人 Skill 两张表

**Files:**

- Modify: `src/store.ts:1-66`
- Test: `src/store.test.ts`

**Interfaces:**

- Produces（`src/store.ts`）：
  - `type PersonalMcp = { name: string; url: string; headersCiphertext: string | null }`
  - `type PersonalSkill = { name: string; content: string }`
  - `store.putUserMcp(userId: string, s: PersonalMcp): void`、`store.listUserMcp(userId: string): PersonalMcp[]`（按 name 排序）、`store.deleteUserMcp(userId: string, name: string): void`
  - `store.putUserSkill(userId: string, name: string, content: string): void`、`store.listUserSkills(userId: string): PersonalSkill[]`（按 name 排序）、`store.deleteUserSkill(userId: string, name: string): void`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/store.test.ts`

- [ ] **Step 1: 写失败的测试**

在 `src/store.test.ts` 的 `describe("store", ...)` 末尾（`});` 之前）追加：

```ts
  it("keeps personal MCP servers per user and overwrites by name", () => {
    const store = openStore(":memory:");
    store.putUserMcp("alice", { name: "b", url: "https://b.example/mcp", headersCiphertext: "ct" });
    store.putUserMcp("alice", { name: "a", url: "https://a.example/mcp", headersCiphertext: null });
    store.putUserMcp("bob", { name: "a", url: "https://bob.example/mcp", headersCiphertext: null });
    store.putUserMcp("alice", { name: "a", url: "https://a2.example/mcp", headersCiphertext: null });

    expect(store.listUserMcp("alice")).toEqual([
      { name: "a", url: "https://a2.example/mcp", headersCiphertext: null },
      { name: "b", url: "https://b.example/mcp", headersCiphertext: "ct" },
    ]);
    expect(store.listUserMcp("bob")).toHaveLength(1);

    store.deleteUserMcp("alice", "a");
    expect(store.listUserMcp("alice").map((s) => s.name)).toEqual(["b"]);
    expect(store.listUserMcp("bob")).toHaveLength(1);
    store.close();
  });

  it("keeps personal Skills per user and overwrites by name", () => {
    const store = openStore(":memory:");
    store.putUserSkill("alice", "s", "v1");
    store.putUserSkill("alice", "s", "v2");
    store.putUserSkill("bob", "s", "other");

    expect(store.listUserSkills("alice")).toEqual([{ name: "s", content: "v2" }]);
    store.deleteUserSkill("alice", "s");
    expect(store.listUserSkills("alice")).toEqual([]);
    expect(store.listUserSkills("bob")).toEqual([{ name: "s", content: "other" }]);
    store.close();
  });
```

Expected: 文件结构合法，新用例因 `putUserMcp` 等方法不存在而失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/store.test.ts
```

Expected: 两个新用例失败（`store.putUserMcp is not a function` / `store.putUserSkill is not a function`），原有 3 个用例通过。

- [ ] **Step 3: 实现**

`src/store.ts` 类型区（第 5 行 `PendingState` 之后）加：

```ts
export type PersonalMcp = { name: string; url: string; headersCiphertext: string | null };
export type PersonalSkill = { name: string; content: string };
```

建表语句块里（`sessions` 表那行之后、反引号结束之前）加两行：

```sql
    CREATE TABLE IF NOT EXISTS user_mcp_servers (user_id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, headers_ciphertext TEXT, PRIMARY KEY (user_id, name));
    CREATE TABLE IF NOT EXISTS user_skills (user_id TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (user_id, name));
```

`return { ... }` 中、`sessionOwner` 之后加：

```ts
    putUserMcp: (userId: string, s: PersonalMcp) =>
      run("INSERT OR REPLACE INTO user_mcp_servers (user_id, name, url, headers_ciphertext) VALUES (?, ?, ?, ?)").run(
        userId,
        s.name,
        s.url,
        s.headersCiphertext,
      ),
    listUserMcp: (userId: string): PersonalMcp[] =>
      run("SELECT name, url, headers_ciphertext FROM user_mcp_servers WHERE user_id = ? ORDER BY name")
        .all(userId)
        .map((r) => ({
          name: r.name as string,
          url: r.url as string,
          headersCiphertext: (r.headers_ciphertext as string | null) ?? null,
        })),
    deleteUserMcp: (userId: string, name: string) =>
      run("DELETE FROM user_mcp_servers WHERE user_id = ? AND name = ?").run(userId, name),
    putUserSkill: (userId: string, name: string, content: string) =>
      run("INSERT OR REPLACE INTO user_skills (user_id, name, content) VALUES (?, ?, ?)").run(userId, name, content),
    listUserSkills: (userId: string): PersonalSkill[] =>
      run("SELECT name, content FROM user_skills WHERE user_id = ? ORDER BY name")
        .all(userId)
        .map((r) => ({ name: r.name as string, content: r.content as string })),
    deleteUserSkill: (userId: string, name: string) =>
      run("DELETE FROM user_skills WHERE user_id = ? AND name = ?").run(userId, name),
```

Expected: 只新增表和方法，已有表与方法不变；已有的库文件靠 `CREATE TABLE IF NOT EXISTS` 自动补表。

- [ ] **Step 4: 运行并确认变绿**

```bash
pnpm vitest run src/store.test.ts
pnpm typecheck
```

Expected: `store.test.ts` 5 个用例全过；typecheck 无报错。

---

## Task 2: URL 防护：只允许公网 https

**Files:**

- Create: `src/url-guard.ts`
- Create: `src/url-guard.test.ts`

**Interfaces:**

- Produces（`src/url-guard.ts`）：
  - `isBlockedAddress(ip: string): boolean`
  - `assertPublicHttps(raw: string, resolve?: (host: string) => Promise<string[]>): Promise<void>`：不合规时抛 `Error`，消息为面向用户的中文原因。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/url-guard.test.ts`

- [ ] **Step 1: 写失败的测试**

创建 `src/url-guard.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { assertPublicHttps, isBlockedAddress } from "./url-guard.ts";

describe("isBlockedAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
  ])("blocks %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.63.255.255", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );
});

describe("assertPublicHttps", () => {
  const publicHost = async () => ["93.184.216.34"];

  it("accepts an https URL that resolves to a public address", async () => {
    await expect(assertPublicHttps("https://mcp.example.com/mcp", publicHost)).resolves.toBeUndefined();
  });

  it.each([
    ["http://mcp.example.com/mcp", "https"],
    ["ftp://mcp.example.com", "https"],
    ["not a url", "无效"],
    ["https://user:pw@mcp.example.com/mcp", "凭据"],
  ])("rejects %s", async (url, reason) => {
    await expect(assertPublicHttps(url, publicHost)).rejects.toThrow(reason);
  });

  it("rejects a hostname that resolves to any private address", async () => {
    await expect(assertPublicHttps("https://evil.example/mcp", async () => ["93.184.216.34", "10.0.0.5"])).rejects.toThrow(
      "不允许",
    );
  });

  it("rejects IP literals and numeric forms without resolving", async () => {
    const neverResolve = async () => {
      throw new Error("should not resolve");
    };
    await expect(assertPublicHttps("https://127.0.0.1/mcp", neverResolve)).rejects.toThrow("不允许");
    await expect(assertPublicHttps("https://[::1]/mcp", neverResolve)).rejects.toThrow("不允许");
    await expect(assertPublicHttps("https://2130706433/mcp", neverResolve)).rejects.toThrow("不允许");
  });

  it("rejects a hostname that cannot be resolved", async () => {
    await expect(
      assertPublicHttps("https://nope.example/mcp", async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toThrow("无法解析");
  });
});
```

Expected: 因 `./url-guard.ts` 不存在而整个文件失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/url-guard.test.ts
```

Expected: 失败，原因是找不到模块 `./url-guard.ts`。

- [ ] **Step 3: 实现**

创建 `src/url-guard.ts`：

```ts
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const v4ToInt = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
];

const blockedV4 = (ip: string) => {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4ToInt(base) / 2 ** (32 - bits)));
};

function expandV6(ip: string): number[] {
  let s = ip.split("%")[0].toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)?.[1];
  if (v4) {
    const n = v4ToInt(v4);
    s = `${s.slice(0, -v4.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array<string>(8 - h.length - t.length).fill("0");
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16));
}

const groupsToV4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

export function isBlockedAddress(ip: string): boolean {
  if (isIP(ip) === 4) return blockedV4(ip);
  const g = expandV6(ip);
  if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return true;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 6)) return blockedV4(groupsToV4(g[6], g[7]));
  if (zeros(0, 5) && g[5] === 0xffff) return blockedV4(groupsToV4(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return blockedV4(groupsToV4(g[6], g[7]));
  return false;
}

const lookupAll = async (host: string) => {
  try {
    return (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    throw new Error("无法解析该域名");
  }
};

// shortcut: checked at PUT time and before each Run, but the SDK resolves the name again when it connects (DNS rebinding window); pin the resolved address if that becomes a concern.
export async function assertPublicHttps(raw: string, resolve: (host: string) => Promise<string[]> = lookupAll): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL 无效");
  }
  if (url.protocol !== "https:") throw new Error("只允许 https 地址");
  if (url.username || url.password) throw new Error("URL 不能包含凭据");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : await resolve(host);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) throw new Error("不允许访问该地址");
}
```

Expected: 解析 IPv4、IPv6（含 `::ffff:` 映射、`64:ff9b::/96` NAT64、`::a.b.c.d` 兼容写法）；`new URL` 会把 `2130706433` 之类数字写法规范化成 `127.0.0.1`，被 IP 字面量分支拦下。

- [ ] **Step 4: 运行并确认变绿**

```bash
pnpm vitest run src/url-guard.test.ts
pnpm typecheck
```

Expected: 全部用例通过；typecheck 无报错。

---

## Task 3: Host 接缝：`mcp.connect` 改传 headers，新增 `mcp.remove` 与 `skills.list`

**Files:**

- Modify: `src/host.ts:46-61, 96-116`
- Modify: `src/host.test.ts:4-71, 73`
- Modify: `src/mcp.ts:31`（只改调用，整体重写在 Task 4）
- Modify: `src/mcp.test.ts:37-40`
- Modify: `test/helpers/fake-host.ts`
- Modify: `test/token-persistence.e2e.test.ts:62`

**Interfaces:**

- Produces（`src/host.ts`）：
  - `Host["mcp"]`：`connect(input: { directory: string; server: string; url: string; headers: Record<string, string> }): Promise<McpOutcome>`（替换原来的 `token: string`）；新增 `remove(input: { directory: string; server: string }): Promise<void>`（失败只记日志，不抛）。
  - `Host["skills"]`：`list(directory: string): Promise<string[]>`（SDK 抛错时记日志并返回 `[]`）。
- Produces（`test/helpers/fake-host.ts`）：`createFakeHost({ skills?: () => string[] })`；`log.removes: unknown[]`、`log.lists: string[]`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/host.test.ts src/mcp.test.ts`

- [ ] **Step 1: 写失败的测试（`src/host.test.ts`）**

① 把 `stub` 的签名与 `calls`、`sdk` 扩展（替换第 6–7 行与第 17 行附近）：

```ts
const stub = (
  o: { events?: unknown[]; status?: Status; throwOn?: "add" | "connect" | "list" | "remove" | "skills" } = {},
) => {
  const calls = {
    subscribe: [] as any[],
    create: [] as any[],
    prompt: [] as any[],
    interrupt: [] as any[],
    reply: [] as any[],
    cancel: [] as any[],
    add: [] as any[],
    connect: [] as any[],
    list: [] as any[],
    remove: [] as any[],
    skills: [] as any[],
    close: 0,
  };
```

在 `sdk.mcp` 对象里 `list` 之后加 `remove`，并在 `mcp` 与 `close` 之间加 `skill`：

```ts
      remove: async (input: any) => {
        if (o.throwOn === "remove") throw new Error("remove boom");
        calls.remove.push(input);
      },
```

```ts
    skill: {
      list: async (input: any) => {
        if (o.throwOn === "skills") throw new Error("skills boom");
        calls.skills.push(input);
        return { data: [{ name: "a" }, { name: "b" }] };
      },
    },
```

② 把 `connectInput` 改为：

```ts
const connectInput = { directory: "/ws/alice", server: "s", url: "http://s.local/mcp", headers: { Authorization: "Bearer tok" } };
```

③ 在 `"maps a server that rejects the token to needs-auth"` 之前追加：

```ts
  it("sends no headers field when there are none", async () => {
    const { calls, host } = stub();
    await host.mcp.connect({ ...connectInput, headers: {} });
    expect(calls.add[0].config).toEqual({ type: "remote", url: "http://s.local/mcp" });
  });

  it("removes an MCP server from the Workspace and swallows a failure", async () => {
    const ok = stub();
    await ok.host.mcp.remove({ directory: "/ws/alice", server: "s" });
    expect(ok.calls.remove).toEqual([{ server: "s", location }]);

    const failing = stub({ throwOn: "remove" });
    await expect(failing.host.mcp.remove({ directory: "/ws/alice", server: "s" })).resolves.toBeUndefined();
  });

  it("lists Skill names for the directory, and returns an empty list when the SDK throws", async () => {
    const ok = stub();
    expect(await ok.host.skills.list("/ws/alice")).toEqual(["a", "b"]);
    expect(ok.calls.skills).toEqual([{ location }]);

    const failing = stub({ throwOn: "skills" });
    expect(await failing.host.skills.list("/ws/alice")).toEqual([]);
  });
```

Expected: 新用例因 `host.mcp.remove` / `host.skills` 不存在、`headers` 未被使用而失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/host.test.ts
```

Expected: 上述新用例失败；`adds, connects and checks...` 因配置里仍用 `token` 而失败。

- [ ] **Step 3: 实现 `src/host.ts`**

把 `Host` 的 `mcp` 一行（第 59 行）换成：

```ts
  mcp: {
    connect(input: { directory: string; server: string; url: string; headers: Record<string, string> }): Promise<McpOutcome>;
    remove(input: { directory: string; server: string }): Promise<void>;
  };
  skills: { list(directory: string): Promise<string[]> };
```

把 `adaptSdk` 里 `mcp` 实现（第 96–116 行）换成：

```ts
    mcp: {
      async connect({ directory, server, url, headers }) {
        const location = { directory };
        try {
          await sdk.mcp.add({
            server,
            location,
            config: { type: "remote", url, ...(Object.keys(headers).length > 0 ? { headers } : {}) },
          });
          await sdk.mcp.connect({ server, location });
          const { data } = await sdk.mcp.list({ location });
          const status = data.find((entry) => entry.name === server)?.status;
          if (status?.status === "connected") return "connected";
          console.error(`mcp ${server} is not connected:`, status);
          return status?.status === "needs_auth" ? "needs-auth" : "unavailable";
        } catch (err) {
          console.error(`mcp ${server} failed to connect:`, err);
          return "unavailable";
        }
      },
      async remove({ directory, server }) {
        try {
          await sdk.mcp.remove({ server, location: { directory } });
        } catch (err) {
          console.error(`mcp ${server} failed to remove:`, err);
        }
      },
    },

    skills: {
      async list(directory) {
        try {
          const { data } = await sdk.skill.list({ location: { directory } });
          return data.map((skill) => skill.name);
        } catch (err) {
          console.error("skill list failed:", err);
          return [];
        }
      },
    },
```

- [ ] **Step 4: 让其余调用方编译通过**

`src/mcp.ts` 第 31 行改为：

```ts
        const outcome = await deps.host.mcp.connect({
          directory,
          server: c.name,
          url: c.url,
          headers: { Authorization: `Bearer ${c.token}` },
        });
```

`src/mcp.test.ts` 第 37–40 行的期望改为：

```ts
    expect(s.fake.log.connects).toEqual([
      { directory: "/ws/alice", server: "a", url: "http://a.local/mcp", headers: { Authorization: "Bearer tok-a" } },
      { directory: "/ws/alice", server: "b", url: "http://b.local/mcp", headers: { Authorization: "Bearer tok-b" } },
    ]);
```

`test/token-persistence.e2e.test.ts` 第 62 行改为：

```ts
        const outcome = await host.mcp.connect({
          directory: workspace,
          server: "oauth-fake",
          url: fake.url,
          headers: { Authorization: `Bearer ${token}` },
        });
```

`test/helpers/fake-host.ts`：
- `FakeHostOptions` 加 `skills?: () => string[];`
- `log` 加 `removes: [] as unknown[],` 和 `lists: [] as string[],`
- `host.mcp` 换成（`host` 对象里，紧跟 `mcp` 之后加 `skills`）：

```ts
    mcp: {
      connect: async (input) => {
        log.connects.push(input);
        return options.mcp?.[input.server] ?? "connected";
      },
      remove: async (input) => void log.removes.push(input),
    },
    skills: {
      list: async (directory) => {
        log.lists.push(directory);
        return options.skills?.() ?? [];
      },
    },
```

Expected: 所有引用 `token` 的地方都已改为 `headers`。

- [ ] **Step 5: 运行并确认变绿**

```bash
pnpm vitest run src/host.test.ts src/mcp.test.ts
pnpm typecheck
```

Expected: 两个文件全部通过；typecheck 无报错（含 `scripts`、`test` 目录）。

---

## Task 4: MCP 接入：全局 ∪ 个人统一注入，失败分级，按需移除

**Files:**

- Modify: `src/mcp.ts`（整体重写）
- Modify: `src/mcp.test.ts`（整体重写）
- Modify: `src/server.ts:19-36`
- Modify: `test/helpers/e2e-app.ts:60-70`
- Modify: `src/integration.test.ts:79`

**Interfaces:**

- Consumes: `store.listMcpServers()`、`store.listUserMcp(userId)`（Task 1）；`host.mcp.connect/remove`（Task 3）；`decrypt(key, payload)`（`src/crypto.ts`）；`assertPublicHttps`（Task 2）。
- Produces（`src/mcp.ts`）：
  - `createMcpAccess(deps: { host: Pick<Host, "mcp">; store: Pick<Store, "listMcpServers" | "listUserMcp">; oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">; key: Buffer; checkUrl?: (url: string) => Promise<void> })`
  - `.prepare(userId, directory): Promise<McpResult>`（`McpResult` 不变）
  - `.probe(directory: string, entry: { name: string; url: string; headers: Record<string, string> }): Promise<McpOutcome>`：连接一个个人 MCP 并记入"已注入"集合，供 `PUT` 的连通性检查使用。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 重写测试**

整体替换 `src/mcp.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import { createMcpAccess } from "./mcp.ts";
import { encrypt } from "./crypto.ts";
import type { McpOutcome } from "./host.ts";
import type { PersonalMcp } from "./store.ts";
import { createFakeHost } from "../test/helpers/fake-host.ts";

const key = randomBytes(32);

const personalServer = (name: string, headers?: Record<string, string>): PersonalMcp => ({
  name,
  url: `https://${name}.example/mcp`,
  headersCiphertext: headers ? encrypt(key, JSON.stringify(headers)) : null,
});

const setup = (
  o: {
    servers?: string[];
    tokens?: Record<string, string | null>;
    mcp?: Record<string, McpOutcome>;
    personal?: PersonalMcp[];
    checkUrl?: (url: string) => Promise<void>;
  } = {},
) => {
  const names = o.servers ?? ["a"];
  const tokenCalls: string[] = [];
  const fake = createFakeHost({ mcp: o.mcp });
  const state = { personal: o.personal ?? [] };
  const store = {
    listMcpServers: () => [
      ...names.map((name) => ({
        name,
        url: `http://${name}.local/mcp`,
        oauth: { authorizationUrl: "x", tokenUrl: "y", clientId: "c" },
      })),
      { name: "plain", url: "http://plain.local/mcp", oauth: null },
    ],
    listUserMcp: () => state.personal,
  };
  const oauth = {
    accessToken: async (_userId: string, name: string) => {
      tokenCalls.push(name);
      return o.tokens && name in o.tokens ? o.tokens[name] : `tok-${name}`;
    },
  };
  return {
    fake,
    tokenCalls,
    state,
    mcp: createMcpAccess({
      host: fake.host,
      store: store as any,
      oauth: oauth as any,
      key,
      checkUrl: o.checkUrl ?? (async () => {}),
    }),
  };
};

const prepare = (s: ReturnType<typeof setup>) => s.mcp.prepare("alice", "/ws/alice");

const plainConnect = { directory: "/ws/alice", server: "plain", url: "http://plain.local/mcp", headers: {} };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMcpAccess.prepare", () => {
  it("connects every global server with its URL and headers and reports ready", async () => {
    const s = setup({ servers: ["a", "b"] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.fake.log.connects).toEqual([
      { directory: "/ws/alice", server: "a", url: "http://a.local/mcp", headers: { Authorization: "Bearer tok-a" } },
      { directory: "/ws/alice", server: "b", url: "http://b.local/mcp", headers: { Authorization: "Bearer tok-b" } },
      plainConnect,
    ]);
  });

  it("fetches each OAuth token once and none for servers without OAuth", async () => {
    const s = setup({ servers: ["a", "b"] });
    await prepare(s);
    expect(s.tokenCalls).toEqual(["a", "b"]);
  });

  it("fetches no token when no OAuth server is registered, and still connects the plain server", async () => {
    const s = setup({ servers: [] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.tokenCalls).toEqual([]);
    expect(s.fake.log.connects).toEqual([plainConnect]);
  });

  it("returns auth-required listing every missing credential, without connecting anything", async () => {
    const s = setup({ servers: ["a", "b", "c"], tokens: { a: null, c: null } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a", "c"] });
    expect(s.fake.log.connects).toEqual([]);
  });

  it("returns auth-required when the server rejects the token", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "needs-auth" } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a"] });
  });

  it("returns unavailable for an OAuth server the host could not connect, and still connects the others", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
    expect(s.fake.log.connects).toHaveLength(3);
  });

  it("prefers auth-required when one server needs auth and another is unavailable", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable", b: "needs-auth" } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["b"] });
  });

  it("lets a token lookup failure propagate", async () => {
    const fake = createFakeHost();
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [{ name: "a", url: "http://a", oauth: {} }], listUserMcp: () => [] } as any,
      oauth: {
        accessToken: async () => {
          throw new Error("token endpoint down");
        },
      } as any,
      key,
    });
    await expect(mcp.prepare("alice", "/ws/alice")).rejects.toThrow("token endpoint down");
  });

  it("never blocks the Run on a plain global server that is unavailable", async () => {
    const s = setup({ servers: [], mcp: { plain: "unavailable" } });
    expect(await prepare(s)).toEqual({ kind: "ready" });
  });

  it("connects a personal server with its decrypted headers and does not block when it is unavailable", async () => {
    const s = setup({
      servers: [],
      personal: [personalServer("mine", { "X-Api-Key": "k1" })],
      mcp: { mine: "unavailable" },
    });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.fake.log.connects).toContainEqual({
      directory: "/ws/alice",
      server: "mine",
      url: "https://mine.example/mcp",
      headers: { "X-Api-Key": "k1" },
    });
  });

  it("connects a personal server without headers when none are stored", async () => {
    const s = setup({ servers: [], personal: [personalServer("open")] });
    await prepare(s);
    expect(s.fake.log.connects).toContainEqual({
      directory: "/ws/alice",
      server: "open",
      url: "https://open.example/mcp",
      headers: {},
    });
  });

  it("lets a personal server shadow the global one with the same name, without fetching its token", async () => {
    const s = setup({ servers: ["a"], personal: [personalServer("a", { "X-Api-Key": "mine" })] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.tokenCalls).toEqual([]);
    const forA = s.fake.log.connects.filter((c: any) => c.server === "a");
    expect(forA).toEqual([
      { directory: "/ws/alice", server: "a", url: "https://a.example/mcp", headers: { "X-Api-Key": "mine" } },
    ]);
  });

  it("skips a personal server whose URL is rejected and still connects the others", async () => {
    const s = setup({
      servers: [],
      personal: [personalServer("bad"), personalServer("good")],
      checkUrl: async (url) => {
        if (url.includes("bad")) throw new Error("不允许访问该地址");
      },
    });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.fake.log.connects.map((c: any) => c.server)).toEqual(["plain", "good"]);
  });

  it("removes a server that is no longer wanted, exactly once", async () => {
    const s = setup({ servers: [], personal: [personalServer("mine")] });
    await prepare(s);
    s.state.personal = [];
    await prepare(s);
    await prepare(s);
    expect(s.fake.log.removes).toEqual([{ directory: "/ws/alice", server: "mine" }]);
  });

  it("brings the global server back when the personal one that shadowed it is deleted, without removing it", async () => {
    const s = setup({ servers: ["a"], personal: [personalServer("a")] });
    await prepare(s);
    s.state.personal = [];
    await prepare(s);
    expect(s.fake.log.removes).toEqual([]);
    expect(s.fake.log.connects.at(-2)).toEqual({
      directory: "/ws/alice",
      server: "a",
      url: "http://a.local/mcp",
      headers: { Authorization: "Bearer tok-a" },
    });
  });

  it("tracks injected names per Workspace directory", async () => {
    const s = setup({ servers: [], personal: [personalServer("mine")] });
    await s.mcp.prepare("alice", "/ws/alice");
    s.state.personal = [];
    await s.mcp.prepare("bob", "/ws/bob");
    expect(s.fake.log.removes).toEqual([]);
  });
});

describe("createMcpAccess.probe", () => {
  it("connects the server, returns the outcome, and remembers it so a later prepare can remove it", async () => {
    const s = setup({ servers: [], mcp: { mine: "needs-auth" } });
    const outcome = await s.mcp.probe("/ws/alice", { name: "mine", url: "https://mine.example/mcp", headers: { A: "1" } });
    expect(outcome).toBe("needs-auth");
    expect(s.fake.log.connects).toEqual([
      { directory: "/ws/alice", server: "mine", url: "https://mine.example/mcp", headers: { A: "1" } },
    ]);

    await prepare(s);
    expect(s.fake.log.removes).toEqual([{ directory: "/ws/alice", server: "mine" }]);
  });
});
```

Expected: 文件结构合法；因新实现不存在，多个用例失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 失败，原因是当前 `createMcpAccess` 不读 `listUserMcp`、不连非 OAuth 服务器、没有 `probe`/`remove` 逻辑。

- [ ] **Step 3: 实现 `src/mcp.ts`**

整体替换：

```ts
import type { Host, McpOutcome } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";
import { decrypt } from "./crypto.ts";
import { assertPublicHttps } from "./url-guard.ts";

export type McpResult =
  | { kind: "ready" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "unavailable"; servers: string[] };

type Entry = { name: string; url: string; headers: Record<string, string> };

export function createMcpAccess(deps: {
  host: Pick<Host, "mcp">;
  store: Pick<Store, "listMcpServers" | "listUserMcp">;
  oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
  key: Buffer;
  checkUrl?: (url: string) => Promise<void>;
}) {
  const checkUrl = deps.checkUrl ?? assertPublicHttps;
  // shortcut: injected names live in this process only, like the host's mcp.add overrides (ADR-0003); both vanish on restart, so nothing stale survives.
  const injected = new Map<string, Set<string>>();

  const connect = (directory: string, entry: Entry): Promise<McpOutcome> => {
    if (!injected.has(directory)) injected.set(directory, new Set());
    injected.get(directory)!.add(entry.name);
    return deps.host.mcp.connect({ directory, server: entry.name, url: entry.url, headers: entry.headers });
  };

  return {
    async prepare(userId: string, directory: string): Promise<McpResult> {
      const personal = deps.store.listUserMcp(userId);
      const shadowed = new Set(personal.map((p) => p.name));

      const blocking: Entry[] = [];
      const optional: Entry[] = [];
      const missing: string[] = [];
      for (const s of deps.store.listMcpServers()) {
        if (shadowed.has(s.name)) continue;
        if (!s.oauth) {
          optional.push({ name: s.name, url: s.url, headers: {} });
          continue;
        }
        const token = await deps.oauth.accessToken(userId, s.name);
        if (token) blocking.push({ name: s.name, url: s.url, headers: { Authorization: `Bearer ${token}` } });
        else missing.push(s.name);
      }
      if (missing.length > 0) return { kind: "auth-required", servers: missing };

      for (const p of personal) {
        try {
          await checkUrl(p.url);
          const headers = p.headersCiphertext ? (JSON.parse(decrypt(deps.key, p.headersCiphertext)) as Record<string, string>) : {};
          optional.push({ name: p.name, url: p.url, headers });
        } catch (err) {
          console.error(`personal mcp ${p.name} skipped:`, err);
        }
      }

      const needsAuth: string[] = [];
      const unavailable: string[] = [];
      for (const entry of blocking) {
        const outcome = await connect(directory, entry);
        if (outcome === "needs-auth") needsAuth.push(entry.name);
        else if (outcome === "unavailable") unavailable.push(entry.name);
      }
      for (const entry of optional) {
        const outcome = await connect(directory, entry);
        if (outcome !== "connected") console.error(`mcp ${entry.name} skipped: ${outcome}`);
      }

      const wanted = new Set([...blocking, ...optional].map((e) => e.name));
      const known = injected.get(directory) ?? new Set<string>();
      for (const name of [...known]) {
        if (wanted.has(name)) continue;
        known.delete(name);
        await deps.host.mcp.remove({ directory, server: name });
      }

      if (needsAuth.length > 0) return { kind: "auth-required", servers: needsAuth };
      if (unavailable.length > 0) return { kind: "unavailable", servers: unavailable };
      return { kind: "ready" };
    },

    probe: (directory: string, entry: Entry): Promise<McpOutcome> => connect(directory, entry),
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
```

Expected: 全局 OAuth 仍先取 token、缺失即返回且不触碰 Host；非 OAuth 与个人项不阻断；同名个人项跳过全局项；个人项被删除后不再出现在 `wanted`，于是被 `mcp.remove`。

- [ ] **Step 4: 让其余调用方编译通过**

`src/server.ts`：把第 25–29 行的 `createOAuth` 之前加 `key`，并改 `oauth` 与 `mcp`：

```ts
const key = Buffer.from(config.TOKEN_KEY, "hex");
const oauth = createOAuth({
  store,
  key,
  redirectUri: `${config.PUBLIC_BASE_URL}/oauth/callback`,
});
```

```ts
const mcp = createMcpAccess({ host, store, oauth, key });
```

`test/helpers/e2e-app.ts`（第 65–69 行）：

```ts
  const store = openStore(":memory:");
  const key = randomBytes(32);
  const oauth = createOAuth({ store, key, redirectUri: "http://localhost/cb" });
  const workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
  const forms = createForms({ host });
  const mcp = createMcpAccess({ host, store, oauth, key });
```

`src/integration.test.ts` 第 79 行：

```ts
        return await createMcpAccess({ host, store, oauth, key: randomBytes(32) }).prepare("alice", directory);
```

Expected: 无其他 `createMcpAccess` 调用方遗漏（`scripts/`、`test/` 中已 grep 确认只有以上位置）。

- [ ] **Step 5: 运行并确认变绿**

```bash
pnpm vitest run src/mcp.test.ts
pnpm typecheck
```

Expected: `mcp.test.ts` 全部通过；typecheck 无报错。

---

## Task 5: Skill 校验与"等 SDK 可见"的辅助函数

**Files:**

- Create: `src/skills.ts`
- Create: `src/skills.test.ts`

**Interfaces:**

- Consumes: `Host["skills"]`（Task 3）。
- Produces（`src/skills.ts`）：
  - `SKILL_NAME: RegExp`、`MAX_SKILL_BYTES = 65536`、`MAX_SKILLS_PER_USER = 50`
  - `frontmatterName(content: string): string | undefined`
  - `validateSkill(name: string, content: string): string | null`（返回中文错误或 `null`）
  - `waitForSkills(host: Pick<Host, "skills">, directory: string, expect: { changed: string[]; removed: string[] }, opts?: { timeoutMs?: number; intervalMs?: number }): Promise<boolean>`：`changed` 都出现且 `removed` 都消失时返回 `true`，超时返回 `false`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/skills.test.ts`

- [ ] **Step 1: 写失败的测试**

创建 `src/skills.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { frontmatterName, validateSkill, waitForSkills, MAX_SKILL_BYTES } from "./skills.ts";

const skill = (name: string) => `---\nname: ${name}\ndescription: d\n---\nbody\n`;

describe("frontmatterName", () => {
  it("reads the name from the leading frontmatter, with LF, CRLF or quotes", () => {
    expect(frontmatterName(skill("demo"))).toBe("demo");
    expect(frontmatterName("---\r\nname: demo\r\n---\r\nx")).toBe("demo");
    expect(frontmatterName('---\nname: "demo"\n---\n')).toBe("demo");
  });

  it("returns undefined without frontmatter or without a name", () => {
    expect(frontmatterName("no frontmatter")).toBeUndefined();
    expect(frontmatterName("---\ndescription: d\n---\n")).toBeUndefined();
    expect(frontmatterName("body\n---\nname: late\n---\n")).toBeUndefined();
  });
});

describe("validateSkill", () => {
  it("accepts a well-formed Skill", () => {
    expect(validateSkill("demo", skill("demo"))).toBeNull();
  });

  it.each(["Demo", "a_b", "../x", "", "a".repeat(65)])("rejects the name %j", (name) => {
    expect(validateSkill(name, skill(name))).toContain("名称");
  });

  it("rejects a frontmatter name that differs from the path name", () => {
    expect(validateSkill("demo", skill("other"))).toContain("frontmatter");
  });

  it("rejects content over 64KB", () => {
    const big = `${skill("demo")}${"x".repeat(MAX_SKILL_BYTES)}`;
    expect(validateSkill("demo", big)).toContain("64KB");
  });
});

describe("waitForSkills", () => {
  const fast = { timeoutMs: 100, intervalMs: 5 };
  const hostWith = (sequence: string[][]) => {
    let calls = 0;
    return {
      calls: () => calls,
      host: { skills: { list: async () => sequence[Math.min(calls++, sequence.length - 1)] } },
    };
  };

  it("returns true as soon as changed Skills appear and removed ones disappear", async () => {
    const h = hostWith([["old"], ["old"], ["new"]]);
    expect(await waitForSkills(h.host, "/ws", { changed: ["new"], removed: ["old"] }, fast)).toBe(true);
    expect(h.calls()).toBe(3);
  });

  it("returns false when the host never catches up", async () => {
    const h = hostWith([["old"]]);
    expect(await waitForSkills(h.host, "/ws", { changed: ["new"], removed: [] }, fast)).toBe(false);
  });

  it("returns false when a removed Skill never disappears", async () => {
    const h = hostWith([["gone"]]);
    expect(await waitForSkills(h.host, "/ws", { changed: [], removed: ["gone"] }, fast)).toBe(false);
  });
});
```

Expected: 因 `./skills.ts` 不存在而失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/skills.test.ts
```

Expected: 失败，找不到模块 `./skills.ts`。

- [ ] **Step 3: 实现**

创建 `src/skills.ts`：

```ts
import type { Host } from "./host.ts";

export const SKILL_NAME = /^[a-z0-9-]{1,64}$/;
export const MAX_SKILL_BYTES = 64 * 1024;
export const MAX_SKILLS_PER_USER = 50;

export function frontmatterName(content: string): string | undefined {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  const name = block ? /^name:\s*(.+?)\s*$/m.exec(block)?.[1] : undefined;
  return name?.replace(/^(["'])(.*)\1$/, "$2");
}

export function validateSkill(name: string, content: string): string | null {
  if (!SKILL_NAME.test(name)) return "Skill 名称只能包含小写字母、数字和连字符，最长 64 位";
  if (Buffer.byteLength(content, "utf8") > MAX_SKILL_BYTES) return "SKILL.md 不能超过 64KB";
  if (frontmatterName(content) !== name) return "SKILL.md 的 frontmatter name 必须与路径中的名称一致";
  return null;
}

export async function waitForSkills(
  host: Pick<Host, "skills">,
  directory: string,
  expect: { changed: string[]; removed: string[] },
  { timeoutMs = 3000, intervalMs = 100 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const visible = new Set(await host.skills.list(directory));
    if (expect.changed.every((n) => visible.has(n)) && expect.removed.every((n) => !visible.has(n))) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
```

- [ ] **Step 4: 运行并确认变绿**

```bash
pnpm vitest run src/skills.test.ts
pnpm typecheck
```

Expected: 全部通过；typecheck 无报错。

---

## Task 6: Workspace 同步：镜像"全局 ∪ 个人"Skill，`opencode.jsonc` 只留工具禁用

**Files:**

- Modify: `src/workspace.ts`（整体重写）
- Modify: `src/workspace.test.ts`
- Modify: `src/server.ts`、`test/helpers/e2e-app.ts`、`src/integration.test.ts`、`test/tool-visibility.e2e.test.ts`、`test/token-persistence.e2e.test.ts`、`scripts/spike-gates.ts`（调用方）

**Interfaces:**

- Consumes: `store.getWorkspace`、`store.saveWorkspace`、`store.listUserSkills`（Task 1）；`waitForSkills`（Task 5）；`Host["skills"]`（Task 3）。
- Produces（`src/workspace.ts`）：
  - `buildWorkspaceConfig()`：无参数，只含 `tools`（不再含 `mcp`）。
  - `createWorkspaces(deps: { store: Store; rootDir: string; skillsDir: string; host: Pick<Host, "skills"> })`，返回 `{ provision(userId): Promise<{ directory: string }>; sync(userId): Promise<void> }`。
  - `type Workspaces = ReturnType<typeof createWorkspaces>`。
  - `sync`：用户没有 Workspace 时直接返回；同一用户串行；只在有 Skill 变化或移除时才调用 `host.skills.list`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/workspace.test.ts`

- [ ] **Step 1: 写失败的测试**

整体替换 `src/workspace.test.ts`：

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "./store.ts";
import { createWorkspaces, isSafeUserId } from "./workspace.ts";
import { createFakeHost } from "../test/helpers/fake-host.ts";

let root: string;
let skillsDir: string;

const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bv-ws-"));
  skillsDir = join(root, "skills");
  await mkdir(join(skillsDir, "demo"), { recursive: true });
  await writeFile(join(skillsDir, "demo", "SKILL.md"), skill("demo", "d"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const setup = (skills?: () => string[]) => {
  const store = openStore(":memory:");
  const fake = createFakeHost({ skills });
  const ws = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir, host: fake.host });
  return { store, fake, ws };
};

const skillDirs = (directory: string) => readdir(join(directory, ".agents", "skills"));
const skillText = (directory: string, name: string) => readFile(join(directory, ".agents", "skills", name, "SKILL.md"), "utf8");

describe("workspace provisioning", () => {
  it("writes only the tool config (no MCP servers) and copies the global Skills", async () => {
    const { store, ws } = setup();
    store.addMcpServer({ name: "public", url: "http://p", oauth: null });

    const { directory } = await ws.provision("alice");

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(config.mcp).toBeUndefined();
    expect(config.tools.edit).toBe(false);
    expect(config.tools.opencode_worktree_create).toBe(false);
    expect(await skillDirs(directory)).toEqual(["demo"]);
    expect(store.getWorkspace("alice")).toBe(directory);
    store.close();
  });

  it("overlays personal Skills on the global ones, personal winning by name", async () => {
    const { store, ws } = setup();
    store.putUserSkill("alice", "demo", skill("demo", "mine"));
    store.putUserSkill("alice", "extra", skill("extra", "x"));

    const { directory } = await ws.provision("alice");

    expect((await skillDirs(directory)).sort()).toEqual(["demo", "extra"]);
    expect(await skillText(directory, "demo")).toContain("description: mine");
    store.close();
  });

  it("rejects user ids that could escape the root directory", () => {
    expect(isSafeUserId("alice")).toBe(true);
    expect(isSafeUserId("../etc")).toBe(false);
    expect(isSafeUserId("a/b")).toBe(false);
  });
});

describe("workspace sync", () => {
  it("mirrors added, changed and deleted personal Skills and waits for the host to see each change", async () => {
    const visible = ["demo"];
    const { store, fake, ws } = setup(() => visible);
    const { directory } = await ws.provision("alice");

    store.putUserSkill("alice", "mine", skill("mine", "v1"));
    visible.push("mine");
    await ws.sync("alice");
    expect((await skillDirs(directory)).sort()).toEqual(["demo", "mine"]);
    expect(await skillText(directory, "mine")).toContain("v1");

    store.putUserSkill("alice", "mine", skill("mine", "v2"));
    await ws.sync("alice");
    expect(await skillText(directory, "mine")).toContain("v2");

    store.deleteUserSkill("alice", "mine");
    visible.splice(visible.indexOf("mine"), 1);
    await ws.sync("alice");
    expect(await skillDirs(directory)).toEqual(["demo"]);
    expect(fake.log.lists).toEqual([directory, directory, directory]);
    store.close();
  });

  it("restores the global Skill when its personal override is deleted", async () => {
    const { store, ws } = setup(() => ["demo"]);
    const { directory } = await ws.provision("alice");
    store.putUserSkill("alice", "demo", skill("demo", "mine"));
    await ws.sync("alice");
    expect(await skillText(directory, "demo")).toContain("description: mine");

    store.deleteUserSkill("alice", "demo");
    await ws.sync("alice");
    expect(await skillText(directory, "demo")).toContain("description: d");
    store.close();
  });

  it("does not ask the host anything when nothing changed", async () => {
    const { store, fake, ws } = setup();
    await ws.provision("alice");
    await ws.sync("alice");
    await ws.sync("alice");
    expect(fake.log.lists).toEqual([]);
    store.close();
  });

  it("rewrites a stale opencode.jsonc that still lists MCP servers", async () => {
    const { store, ws } = setup();
    const { directory } = await ws.provision("alice");
    await writeFile(join(directory, "opencode.jsonc"), JSON.stringify({ mcp: { servers: { old: {} } }, tools: {} }));

    await ws.sync("alice");

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(config.mcp).toBeUndefined();
    expect(config.tools.edit).toBe(false);
    store.close();
  });

  it("does nothing for a user without a Workspace", async () => {
    const { store, fake, ws } = setup();
    await expect(ws.sync("nobody")).resolves.toBeUndefined();
    expect(fake.log.lists).toEqual([]);
    store.close();
  });

  it("runs concurrent syncs for the same user one after another and ends with the latest content", async () => {
    const { store, ws } = setup(() => ["demo", "mine"]);
    const { directory } = await ws.provision("alice");
    store.putUserSkill("alice", "mine", skill("mine", "v1"));
    const first = ws.sync("alice");
    store.putUserSkill("alice", "mine", skill("mine", "v2"));
    const second = ws.sync("alice");
    await Promise.all([first, second]);
    expect(await skillText(directory, "mine")).toContain("v2");
    store.close();
  });
});
```

Expected: 因 `createWorkspaces` 没有 `host`/`sync`、`config.mcp` 仍存在而失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/workspace.test.ts
```

Expected: 多个用例失败（`ws.sync is not a function` 等）。

- [ ] **Step 3: 实现 `src/workspace.ts`**

整体替换：

```ts
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import { waitForSkills } from "./skills.ts";

export const isSafeUserId = (userId: string) => /^[A-Za-z0-9_-]{1,64}$/.test(userId);

export const DISABLED_TOOLS = [
  "bash",
  "edit",
  "read",
  "write",
  "glob",
  "grep",
  "shell",
  "webfetch",
  "websearch",
  "subagent",
  "generate_image",
  "generate_video",
  "execute",
  "search",
  "automation_create",
  "automation_delete",
  "automation_list",
  "automation_pause",
  "automation_resume",
  "opencode_list_mcp_events",
  "opencode_list_mcp_resources",
  "opencode_models",
  "opencode_read_mcp_resource",
  "opencode_session_move",
  "opencode_session_rename",
  "opencode_worktree_create",
  "opencode_worktree_list",
  "opencode_worktree_remove",
];

export function buildWorkspaceConfig() {
  return { tools: Object.fromEntries(DISABLED_TOOLS.map((t) => [t, false])) };
}

type Tree = Map<string, Buffer>;

async function readTree(dir: string): Promise<Tree> {
  const tree: Tree = new Map();
  let entries;
  try {
    entries = await readdir(dir, { recursive: true, withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return tree;
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    tree.set(relative(dir, full).split(sep).join("/"), await readFile(full));
  }
  return tree;
}

// Write-to-temp-then-rename so the host's file watcher never reads a half-written file.
async function writeAtomic(file: string, data: Buffer | string) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

async function writeTree(dest: string, files: Tree): Promise<boolean> {
  const existing = await readTree(dest);
  let changed = false;
  for (const [rel, data] of files) {
    if (existing.get(rel)?.equals(data)) continue;
    await writeAtomic(join(dest, rel), data);
    changed = true;
  }
  for (const rel of existing.keys()) {
    if (files.has(rel)) continue;
    await rm(join(dest, rel), { force: true });
    changed = true;
  }
  return changed;
}

export function createWorkspaces(deps: { store: Store; rootDir: string; skillsDir: string; host: Pick<Host, "skills"> }) {
  // shortcut: one entry per user with a sync in flight, valid for a single gateway instance (ADR-0001).
  const chains = new Map<string, Promise<unknown>>();
  const serial = <T>(userId: string, task: () => Promise<T>): Promise<T> => {
    const run = (chains.get(userId) ?? Promise.resolve()).catch(() => {}).then(task);
    chains.set(userId, run);
    const clean = () => {
      if (chains.get(userId) === run) chains.delete(userId);
    };
    void run.then(clean, clean);
    return run;
  };

  const syncFiles = async (userId: string, directory: string) => {
    await mkdir(directory, { recursive: true });
    const configText = JSON.stringify(buildWorkspaceConfig(), null, 2);
    const configFile = join(directory, "opencode.jsonc");
    if ((await readFile(configFile, "utf8").catch(() => null)) !== configText) await writeAtomic(configFile, configText);

    const desired = new Map<string, Tree>();
    for (const entry of await readdir(deps.skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) desired.set(entry.name, await readTree(join(deps.skillsDir, entry.name)));
    }
    for (const s of deps.store.listUserSkills(userId)) desired.set(s.name, new Map([["SKILL.md", Buffer.from(s.content)]]));

    const root = join(directory, ".agents", "skills");
    await mkdir(root, { recursive: true });
    const changed: string[] = [];
    for (const [name, files] of desired) {
      if (await writeTree(join(root, name), files)) changed.push(name);
    }
    const removed: string[] = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || desired.has(entry.name)) continue;
      await rm(join(root, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    }
    return { changed, removed };
  };

  return {
    async provision(userId: string): Promise<{ directory: string }> {
      if (!isSafeUserId(userId)) throw new Error("非法的用户 ID");
      const directory = join(deps.rootDir, userId);
      await serial(userId, () => syncFiles(userId, directory));
      deps.store.saveWorkspace(userId, directory);
      return { directory };
    },

    async sync(userId: string): Promise<void> {
      const directory = deps.store.getWorkspace(userId);
      if (!directory) return;
      await serial(userId, async () => {
        const { changed, removed } = await syncFiles(userId, directory);
        if (changed.length + removed.length > 0) await waitForSkills(deps.host, directory, { changed, removed });
      });
    },
  };
}

export type Workspaces = ReturnType<typeof createWorkspaces>;
```

Expected: 没有变化的文件不会被重写（不触发监听器）；个人 Skill 的单文件用 temp+rename 写入；全局 Skill 的子目录文件同样镜像，多余文件和目录会被清掉。

- [ ] **Step 4: 更新调用方**

- `src/server.ts` 的 `createWorkspaces({...})` 加 `host,`：

  ```ts
  const workspaces = createWorkspaces({
    store,
    rootDir: join(dataDir, "users"),
    skillsDir: "skills",
    host,
  });
  ```

- `test/helpers/e2e-app.ts`：`createWorkspaces({ store, rootDir: join(root, "users"), skillsDir, host })`。
- `src/integration.test.ts`：
  - 第 32 行改为 `createWorkspaces({ store, rootDir: join(dir, "users"), skillsDir: join(dir, "skills"), host: { skills: { list: async () => [] } } })`；
  - 第 77 行 `buildWorkspaceConfig([])` 改为 `buildWorkspaceConfig()`。
- `test/tool-visibility.e2e.test.ts` 第 37 行：`createWorkspaces({ store, rootDir: join(root, "users"), skillsDir, host })`。
- `test/token-persistence.e2e.test.ts` 第 41 行：`buildWorkspaceConfig()`。
- `scripts/spike-gates.ts` 第 18 行：`buildWorkspaceConfig()`。

Expected: `grep -rn "buildWorkspaceConfig(\[\])\|createWorkspaces(" src test scripts` 里没有遗漏的旧签名。

- [ ] **Step 5: 运行并确认变绿**

```bash
pnpm vitest run src/workspace.test.ts
pnpm typecheck
```

Expected: `workspace.test.ts` 全部通过；typecheck 无报错。

---

## Task 7: Run 开始前同步 Workspace

**Files:**

- Modify: `src/sessions.ts:18-25, 73-75`
- Modify: `src/sessions.test.ts:10-21` 及新增用例
- Modify: `src/server.ts`、`test/helpers/e2e-app.ts`（调用方）

**Interfaces:**

- Consumes: `workspaces.sync(userId): Promise<void>`（Task 6）。
- Produces: `createSessions` 的 `deps.sync: (userId: string) => Promise<void>`；`send` 在占锁之后、`mcp.prepare` 之前调用它。`sync` 抛错时 `send` 向上抛，且释放 Session 锁。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts`

- [ ] **Step 1: 写失败的测试**

`src/sessions.test.ts`：把 `makeSessions`（第 10–21 行）换成支持 `sync`：

```ts
const makeSessions = (
  fake: FakeHost,
  over: {
    store?: object;
    mcp?: Pick<McpAccess, "prepare">;
    forms?: Pick<Forms, "observe" | "clear">;
    sync?: (userId: string) => Promise<void>;
  } = {},
) =>
  createSessions({
    host: fake.host,
    store: { ...fakeStore, ...over.store } as any,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: fake.host }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
    sync: over.sync ?? (async () => {}),
  });
```

在文件末尾追加：

```ts
describe("send: Workspace sync", () => {
  it("syncs the user's Workspace before preparing MCP access", async () => {
    const fake = createFakeHost();
    const order: string[] = [];
    const sessions = makeSessions(fake, {
      sync: async (userId) => void order.push(`sync:${userId}`),
      mcp: {
        prepare: async () => {
          order.push("prepare");
          return ready;
        },
      },
    });
    const sse = await open(sessions);
    fake.emit(done);
    await collect(sse.body);
    expect(order).toEqual(["sync:alice", "prepare"]);
  });

  it("propagates a sync failure and releases the Session lock", async () => {
    const fake = createFakeHost();
    let fail = true;
    const sessions = makeSessions(fake, {
      sync: async () => {
        if (fail) throw new Error("disk full");
      },
    });
    await expect(sessions.send("alice", "ses_1", "hi", new AbortController().signal)).rejects.toThrow("disk full");

    fail = false;
    const result = await sessions.send("alice", "ses_1", "hi", new AbortController().signal);
    expect(result.kind).toBe("started");
    fake.emit(done);
    await collect(sseOf(result).body);
  });
});
```

Expected: 因 `deps.sync` 从未被调用而失败（第一个用例 `order` 只有 `["prepare"]`；第二个用例 `send` 不会抛错）。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/sessions.test.ts
```

Expected: 两个新用例失败；原有用例通过。

- [ ] **Step 3: 实现**

`src/sessions.ts` 的 `createSessions` deps 里（`directoryOf` 之后）加：

```ts
  sync: (userId: string) => Promise<void>;
```

`send` 里（原第 73–74 行）改为：

```ts
    try {
      await deps.sync(userId);
      const mcp = await deps.mcp.prepare(userId, deps.directoryOf(userId)!);
```

调用方：

- `src/server.ts` 的 `createSessions({...})` 加 `sync: (userId) => workspaces.sync(userId),`。
- `test/helpers/e2e-app.ts` 的 `createSessions({...})` 加 `sync: (userId) => workspaces.sync(userId),`。

Expected: 同步发生在占锁之后，失败时由已有的 `finally` 释放锁。

- [ ] **Step 4: 运行并确认变绿**

```bash
pnpm vitest run src/sessions.test.ts
pnpm typecheck
```

Expected: `sessions.test.ts` 全部通过；typecheck 无报错。

---

## Task 8: `personal.ts`：校验、加密落库、触发同步

**Files:**

- Create: `src/personal.ts`
- Create: `src/personal.test.ts`

**Interfaces:**

- Consumes: `store.*UserMcp/*UserSkill/getWorkspace`（Task 1）；`assertPublicHttps`（Task 2）；`mcp.probe`（Task 4）；`workspaces.sync`（Task 6）；`validateSkill`、`MAX_SKILLS_PER_USER`（Task 5）；`encrypt`/`decrypt`（`src/crypto.ts`）。
- Produces（`src/personal.ts`）：
  - `createPersonal(deps: { store: Pick<Store, "listUserMcp" | "putUserMcp" | "deleteUserMcp" | "listUserSkills" | "putUserSkill" | "deleteUserSkill" | "getWorkspace">; key: Buffer; mcp: Pick<McpAccess, "probe">; workspaces: Pick<Workspaces, "sync">; checkUrl?: (url: string) => Promise<void> })`
  - `listMcp(userId): { name: string; url: string; headerNames: string[] }[]`
  - `putMcp(userId, name, input: { url: string; headers?: Record<string, string> }): Promise<PutMcpResult>`，`PutMcpResult = { kind: "ok"; status: McpOutcome | "unchecked" } | { kind: "invalid"; error: string }`
  - `deleteMcp(userId, name): void`
  - `listSkills(userId): { name: string }[]`
  - `putSkill(userId, name, content): Promise<PutSkillResult>`，`PutSkillResult = { kind: "ok" } | { kind: "invalid"; error: string }`
  - `deleteSkill(userId, name): Promise<void>`
  - `type Personal = ReturnType<typeof createPersonal>`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/personal.test.ts`

- [ ] **Step 1: 写失败的测试**

创建 `src/personal.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { createPersonal } from "./personal.ts";
import { openStore } from "./store.ts";

const skill = (name: string) => `---\nname: ${name}\ndescription: d\n---\n`;

const setup = (o: { checkUrl?: (url: string) => Promise<void> } = {}) => {
  const store = openStore(":memory:");
  const key = randomBytes(32);
  const probes: unknown[][] = [];
  const syncs: string[] = [];
  const personal = createPersonal({
    store,
    key,
    checkUrl: o.checkUrl ?? (async () => {}),
    mcp: {
      probe: async (directory, entry) => {
        probes.push([directory, entry]);
        return "connected";
      },
    },
    workspaces: { sync: async (userId) => void syncs.push(userId) },
  });
  return { store, personal, probes, syncs };
};

describe("personal MCP servers", () => {
  it("stores headers encrypted, never returns their values, and probes the Workspace", async () => {
    const { store, personal, probes } = setup();
    store.saveWorkspace("alice", "/ws/alice");

    const result = await personal.putMcp("alice", "mine", {
      url: "https://mine.example/mcp",
      headers: { Authorization: "Bearer secret" },
    });

    expect(result).toEqual({ kind: "ok", status: "connected" });
    expect(probes).toEqual([
      ["/ws/alice", { name: "mine", url: "https://mine.example/mcp", headers: { Authorization: "Bearer secret" } }],
    ]);
    expect(store.listUserMcp("alice")[0].headersCiphertext).not.toContain("secret");
    expect(personal.listMcp("alice")).toEqual([
      { name: "mine", url: "https://mine.example/mcp", headerNames: ["Authorization"] },
    ]);
    store.close();
  });

  it("reports status unchecked when the user has no Workspace yet, and keeps no headers when none are given", async () => {
    const { store, personal, probes } = setup();
    expect(await personal.putMcp("alice", "open", { url: "https://open.example/mcp" })).toEqual({
      kind: "ok",
      status: "unchecked",
    });
    expect(probes).toEqual([]);
    expect(store.listUserMcp("alice")[0].headersCiphertext).toBeNull();
    expect(personal.listMcp("alice")[0].headerNames).toEqual([]);
    store.close();
  });

  it.each([
    ["a bad name", "bad name!", { url: "https://x.example/mcp" }],
    ["a bad header name", "ok", { url: "https://x.example/mcp", headers: { "bad name": "v" } }],
    ["a header value with a line break", "ok", { url: "https://x.example/mcp", headers: { A: "v\r\nX: y" } }],
    ["a header value over 4096 chars", "ok", { url: "https://x.example/mcp", headers: { A: "v".repeat(4097) } }],
    [
      "more than 20 headers",
      "ok",
      { url: "https://x.example/mcp", headers: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`H${i}`, "v"])) },
    ],
  ])("rejects %s without storing anything", async (_label, name, input) => {
    const { store, personal } = setup();
    expect((await personal.putMcp("alice", name, input)).kind).toBe("invalid");
    expect(store.listUserMcp("alice")).toEqual([]);
    store.close();
  });

  it("rejects a URL the guard refuses, with the guard's reason", async () => {
    const { store, personal } = setup({
      checkUrl: async () => {
        throw new Error("不允许访问该地址");
      },
    });
    expect(await personal.putMcp("alice", "x", { url: "https://10.0.0.1/mcp" })).toEqual({
      kind: "invalid",
      error: "不允许访问该地址",
    });
    expect(store.listUserMcp("alice")).toEqual([]);
    store.close();
  });

  it("allows at most 20 servers per user, but still lets an existing one be updated", async () => {
    const { store, personal } = setup();
    for (let i = 0; i < 20; i++) await personal.putMcp("alice", `s${i}`, { url: "https://x.example/mcp" });
    expect((await personal.putMcp("alice", "extra", { url: "https://x.example/mcp" })).kind).toBe("invalid");
    expect((await personal.putMcp("alice", "s0", { url: "https://y.example/mcp" })).kind).toBe("ok");
    expect(store.listUserMcp("alice")).toHaveLength(20);
    store.close();
  });

  it("deletes only the caller's server", async () => {
    const { store, personal } = setup();
    await personal.putMcp("alice", "mine", { url: "https://a.example/mcp" });
    await personal.putMcp("bob", "mine", { url: "https://b.example/mcp" });
    personal.deleteMcp("alice", "mine");
    expect(personal.listMcp("alice")).toEqual([]);
    expect(personal.listMcp("bob")).toHaveLength(1);
    store.close();
  });
});

describe("personal Skills", () => {
  it("validates, stores, and syncs the Workspace before returning", async () => {
    const { store, personal, syncs } = setup();
    expect(await personal.putSkill("alice", "demo", skill("demo"))).toEqual({ kind: "ok" });
    expect(syncs).toEqual(["alice"]);
    expect(personal.listSkills("alice")).toEqual([{ name: "demo" }]);
    store.close();
  });

  it("rejects a mismatched frontmatter name without storing or syncing", async () => {
    const { store, personal, syncs } = setup();
    const result = await personal.putSkill("alice", "demo", skill("other"));
    expect(result.kind).toBe("invalid");
    expect(personal.listSkills("alice")).toEqual([]);
    expect(syncs).toEqual([]);
    store.close();
  });

  it("allows at most 50 Skills per user, but still lets an existing one be updated", async () => {
    const { store, personal } = setup();
    for (let i = 0; i < 50; i++) await personal.putSkill("alice", `s${i}`, skill(`s${i}`));
    expect((await personal.putSkill("alice", "extra", skill("extra"))).kind).toBe("invalid");
    expect((await personal.putSkill("alice", "s0", skill("s0"))).kind).toBe("ok");
    store.close();
  });

  it("deletes the caller's Skill and syncs", async () => {
    const { store, personal, syncs } = setup();
    await personal.putSkill("alice", "demo", skill("demo"));
    await personal.putSkill("bob", "demo", skill("demo"));
    syncs.length = 0;
    await personal.deleteSkill("alice", "demo");
    expect(personal.listSkills("alice")).toEqual([]);
    expect(personal.listSkills("bob")).toEqual([{ name: "demo" }]);
    expect(syncs).toEqual(["alice"]);
    store.close();
  });
});
```

Expected: 因 `./personal.ts` 不存在而失败。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/personal.test.ts
```

Expected: 失败，找不到模块 `./personal.ts`。

- [ ] **Step 3: 实现**

创建 `src/personal.ts`：

```ts
import { decrypt, encrypt } from "./crypto.ts";
import type { McpOutcome } from "./host.ts";
import type { McpAccess } from "./mcp.ts";
import { MAX_SKILLS_PER_USER, validateSkill } from "./skills.ts";
import type { Store } from "./store.ts";
import { assertPublicHttps } from "./url-guard.ts";
import type { Workspaces } from "./workspace.ts";

const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const MAX_MCP_PER_USER = 20;
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE = 4096;

export type PutMcpResult = { kind: "ok"; status: McpOutcome | "unchecked" } | { kind: "invalid"; error: string };
export type PutSkillResult = { kind: "ok" } | { kind: "invalid"; error: string };

const invalid = (error: string) => ({ kind: "invalid", error }) as const;

export function createPersonal(deps: {
  store: Pick<
    Store,
    "listUserMcp" | "putUserMcp" | "deleteUserMcp" | "listUserSkills" | "putUserSkill" | "deleteUserSkill" | "getWorkspace"
  >;
  key: Buffer;
  mcp: Pick<McpAccess, "probe">;
  workspaces: Pick<Workspaces, "sync">;
  checkUrl?: (url: string) => Promise<void>;
}) {
  const checkUrl = deps.checkUrl ?? assertPublicHttps;

  return {
    listMcp: (userId: string) =>
      deps.store.listUserMcp(userId).map((s) => ({
        name: s.name,
        url: s.url,
        headerNames: s.headersCiphertext ? Object.keys(JSON.parse(decrypt(deps.key, s.headersCiphertext))) : [],
      })),

    async putMcp(
      userId: string,
      name: string,
      input: { url: string; headers?: Record<string, string> },
    ): Promise<PutMcpResult> {
      if (!MCP_NAME.test(name)) return invalid("MCP 名称只能包含字母、数字、下划线和连字符，最长 64 位");
      const headers = input.headers ?? {};
      const entries = Object.entries(headers);
      if (entries.length > MAX_HEADERS) return invalid(`请求头最多 ${MAX_HEADERS} 个`);
      for (const [k, v] of entries) {
        if (!HEADER_NAME.test(k) || v.length > MAX_HEADER_VALUE || /[\r\n]/.test(v)) return invalid(`请求头 ${k} 不合法`);
      }
      if (deps.store.listUserMcp(userId).filter((s) => s.name !== name).length >= MAX_MCP_PER_USER) {
        return invalid(`每个用户最多 ${MAX_MCP_PER_USER} 个 MCP Server`);
      }
      try {
        await checkUrl(input.url);
      } catch (err) {
        return invalid(err instanceof Error ? err.message : "URL 不合法");
      }

      deps.store.putUserMcp(userId, {
        name,
        url: input.url,
        headersCiphertext: entries.length > 0 ? encrypt(deps.key, JSON.stringify(headers)) : null,
      });
      const directory = deps.store.getWorkspace(userId);
      const status = directory ? await deps.mcp.probe(directory, { name, url: input.url, headers }) : "unchecked";
      return { kind: "ok", status };
    },

    deleteMcp: (userId: string, name: string) => void deps.store.deleteUserMcp(userId, name),

    listSkills: (userId: string) => deps.store.listUserSkills(userId).map((s) => ({ name: s.name })),

    async putSkill(userId: string, name: string, content: string): Promise<PutSkillResult> {
      const error = validateSkill(name, content);
      if (error) return invalid(error);
      if (deps.store.listUserSkills(userId).filter((s) => s.name !== name).length >= MAX_SKILLS_PER_USER) {
        return invalid(`每个用户最多 ${MAX_SKILLS_PER_USER} 个 Skill`);
      }
      deps.store.putUserSkill(userId, name, content);
      await deps.workspaces.sync(userId);
      return { kind: "ok" };
    },

    async deleteSkill(userId: string, name: string): Promise<void> {
      deps.store.deleteUserSkill(userId, name);
      await deps.workspaces.sync(userId);
    },
  };
}

export type Personal = ReturnType<typeof createPersonal>;
```

Expected: 校验顺序是名称、请求头、数量、URL；任何一步不合格都不落库、不探测。个人 MCP 删除只写库，下一次 Run 的 `prepare` 会 `mcp.remove`。

- [ ] **Step 4: 运行并确认变绿**

```bash
pnpm vitest run src/personal.test.ts
pnpm typecheck
```

Expected: 全部通过；typecheck 无报错。

---

## Task 9: HTTP 路由与接线

**Files:**

- Modify: `src/app.ts:1-52, 127-132`
- Modify: `src/app.test.ts`
- Modify: `src/server.ts`、`test/helpers/e2e-app.ts`

**Interfaces:**

- Consumes: `Personal`（Task 8）。
- Produces: `createApp` 的 `deps.personal: Personal`，以及 6 个路由（均经 `requireUser`）：
  - `GET /mcp-servers` → 200 `[{ name, url, headerNames }]`
  - `PUT /mcp-servers/:name`，body `{ url: string, headers?: Record<string,string> }` → 200 `{ status }`；校验失败 400 `{ error }`；body 形状不对 400 `{ error: "url is required" }`
  - `DELETE /mcp-servers/:name` → 204
  - `GET /skills` → 200 `[{ name }]`
  - `PUT /skills/:name`，body `{ content: string }` → 204；校验失败 400 `{ error }`；body 形状不对 400 `{ error: "content is required" }`
  - `DELETE /skills/:name` → 204

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 写失败的测试**

`src/app.test.ts`：把 `deps` 的默认桩里加 `personal`（`deps` 的对象里 `forms: formsStub(),` 之后）：

```ts
    personal: personalStub(),
```

并在 `formsStub` 之后加：

```ts
const personalStub = (over: Record<string, unknown> = {}) => ({
  listMcp: () => [{ name: "mine", url: "https://mine.example/mcp", headerNames: ["Authorization"] }],
  putMcp: async () => ({ kind: "ok", status: "connected" }),
  deleteMcp: () => {},
  listSkills: () => [{ name: "demo" }],
  putSkill: async () => ({ kind: "ok" }),
  deleteSkill: async () => {},
  ...over,
});

const send = (base: string, method: string, path: string, body?: unknown, token = "good") =>
  fetch(`${base}${path}`, {
    method,
    headers: { cookie: `admin-token=${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
```

在文件末尾追加：

```ts
describe("personal MCP and Skill routes", () => {
  it("requires a valid admin-token on every route", async () => {
    await withServer(createApp(deps()), async (base) => {
      for (const [method, path] of [
        ["GET", "/mcp-servers"],
        ["PUT", "/mcp-servers/x"],
        ["DELETE", "/mcp-servers/x"],
        ["GET", "/skills"],
        ["PUT", "/skills/x"],
        ["DELETE", "/skills/x"],
      ]) {
        expect((await send(base, method, path, {}, "bad")).status, `${method} ${path}`).toBe(401);
      }
    });
  });

  it("lists the caller's MCP servers and Skills", async () => {
    const calls: unknown[][] = [];
    const personal = personalStub({
      listMcp: (...args: unknown[]) => {
        calls.push(["listMcp", ...args]);
        return [{ name: "mine", url: "https://mine.example/mcp", headerNames: ["Authorization"] }];
      },
      listSkills: (...args: unknown[]) => {
        calls.push(["listSkills", ...args]);
        return [{ name: "demo" }];
      },
    });
    await withServer(createApp(deps({ personal } as any)), async (base) => {
      expect(await (await send(base, "GET", "/mcp-servers")).json()).toEqual([
        { name: "mine", url: "https://mine.example/mcp", headerNames: ["Authorization"] },
      ]);
      expect(await (await send(base, "GET", "/skills")).json()).toEqual([{ name: "demo" }]);
      expect(calls).toEqual([
        ["listMcp", "alice"],
        ["listSkills", "alice"],
      ]);
    });
  });

  it("puts an MCP server for the caller and returns its connection status", async () => {
    const calls: unknown[][] = [];
    const personal = personalStub({
      putMcp: async (...args: unknown[]) => {
        calls.push(args);
        return { kind: "ok", status: "needs-auth" };
      },
    });
    await withServer(createApp(deps({ personal } as any)), async (base) => {
      const res = await send(base, "PUT", "/mcp-servers/mine", { url: "https://mine.example/mcp", headers: { A: "1" } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "needs-auth" });
      expect(calls).toEqual([["alice", "mine", { url: "https://mine.example/mcp", headers: { A: "1" } }]]);
    });
  });

  it("returns 400 for a malformed MCP body and for a rejected one", async () => {
    const personal = personalStub({ putMcp: async () => ({ kind: "invalid", error: "不允许访问该地址" }) });
    await withServer(createApp(deps({ personal } as any)), async (base) => {
      const malformed = await send(base, "PUT", "/mcp-servers/mine", { headers: { A: 1 } });
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toEqual({ error: "url is required" });

      const rejected = await send(base, "PUT", "/mcp-servers/mine", { url: "https://10.0.0.1/mcp" });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ error: "不允许访问该地址" });
    });
  });

  it("deletes an MCP server and a Skill for the caller and returns 204", async () => {
    const calls: unknown[][] = [];
    const personal = personalStub({
      deleteMcp: (...args: unknown[]) => void calls.push(["deleteMcp", ...args]),
      deleteSkill: async (...args: unknown[]) => void calls.push(["deleteSkill", ...args]),
    });
    await withServer(createApp(deps({ personal } as any)), async (base) => {
      expect((await send(base, "DELETE", "/mcp-servers/mine")).status).toBe(204);
      expect((await send(base, "DELETE", "/skills/demo")).status).toBe(204);
      expect(calls).toEqual([
        ["deleteMcp", "alice", "mine"],
        ["deleteSkill", "alice", "demo"],
      ]);
    });
  });

  it("puts a Skill and returns 204, or 400 with the reason", async () => {
    const calls: unknown[][] = [];
    const personal = personalStub({
      putSkill: async (...args: unknown[]) => {
        calls.push(args);
        return args[1] === "bad" ? { kind: "invalid", error: "SKILL.md 不能超过 64KB" } : { kind: "ok" };
      },
    });
    await withServer(createApp(deps({ personal } as any)), async (base) => {
      expect((await send(base, "PUT", "/skills/demo", { content: "c" })).status).toBe(204);
      expect(calls).toEqual([["alice", "demo", "c"]]);

      const rejected = await send(base, "PUT", "/skills/bad", { content: "c" });
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ error: "SKILL.md 不能超过 64KB" });

      const malformed = await send(base, "PUT", "/skills/demo", {});
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toEqual({ error: "content is required" });
    });
  });
});
```

Expected: 新用例得到 404（路由不存在）而失败；原有用例仍通过。

- [ ] **Step 2: 运行并确认变红**

```bash
pnpm vitest run src/app.test.ts
```

Expected: `personal MCP and Skill routes` 下的用例失败。

- [ ] **Step 3: 实现 `src/app.ts`**

文件顶部 import 区加：

```ts
import type { Personal } from "./personal.ts";
```

zod schema 区（`FormCancelBody` 之后）加：

```ts
const McpBody = z.object({ url: z.string().min(1), headers: z.record(z.string(), z.string()).optional() });
const SkillBody = z.object({ content: z.string().min(1) });
```

`createApp` 的 deps 里（`forms` 之后）加 `personal: Personal;`。

在 `router.post("/sessions/:id/forms/:formId/cancel", ...)` 之后、`app.use(bodyParser())` 之前加路由：

```ts
  router.get("/mcp-servers", auth, (ctx) => {
    ctx.body = deps.personal.listMcp(ctx.state.userId);
  });

  router.put("/mcp-servers/:name", auth, async (ctx) => {
    const parsed = McpBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "url is required" };
      return;
    }
    const result = await deps.personal.putMcp(ctx.state.userId, ctx.params.name, parsed.data);
    if (result.kind === "invalid") {
      ctx.status = 400;
      ctx.body = { error: result.error };
      return;
    }
    ctx.body = { status: result.status };
  });

  router.delete("/mcp-servers/:name", auth, (ctx) => {
    deps.personal.deleteMcp(ctx.state.userId, ctx.params.name);
    ctx.status = 204;
  });

  router.get("/skills", auth, (ctx) => {
    ctx.body = deps.personal.listSkills(ctx.state.userId);
  });

  router.put("/skills/:name", auth, async (ctx) => {
    const parsed = SkillBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "content is required" };
      return;
    }
    const result = await deps.personal.putSkill(ctx.state.userId, ctx.params.name, parsed.data.content);
    if (result.kind === "invalid") {
      ctx.status = 400;
      ctx.body = { error: result.error };
      return;
    }
    ctx.status = 204;
  });

  router.delete("/skills/:name", auth, async (ctx) => {
    await deps.personal.deleteSkill(ctx.state.userId, ctx.params.name);
    ctx.status = 204;
  });
```

Expected: 用户只来自 `ctx.state.userId`；路径与 body 都不含 userId。

- [ ] **Step 4: 接线**

`src/server.ts`：import 区加 `import { createPersonal } from "./personal.ts";`；在 `const sessions = ...` 之后加：

```ts
const personal = createPersonal({ store, key, mcp, workspaces });
```

并把 `createApp({ ... })` 改为：

```ts
const app = createApp({ verify: createVerifier(config.BACKEND_ME_URL), workspaces, oauth, sessions, forms, personal });
```

`test/helpers/e2e-app.ts`：import 区加 `import { createPersonal } from "../../src/personal.ts";`；`createApp({...})` 之前加 `const personal = createPersonal({ store, key, mcp, workspaces, checkUrl: async () => {} });`，`createApp` 的参数里加 `personal,`。

Expected: 生产使用默认的 `assertPublicHttps`；E2E 辅助使用放行的 `checkUrl`，因为测试用 `http://127.0.0.1` 的假 MCP。

- [ ] **Step 5: 运行并确认变绿**

```bash
pnpm vitest run src/app.test.ts
pnpm typecheck
```

Expected: `app.test.ts` 全部通过；typecheck 无报错。

---

## Task 10: 真实 SDK 的 E2E 验证与全量检查

**Files:**

- Create: `test/personal.e2e.test.ts`

**Interfaces:**

- Consumes: `createSdk`、`adaptSdk`（`src/host.ts`）；`createWorkspaces`、`createMcpAccess`、`createPersonal`；`startFakeMcp`（`test/fixtures/fake-mcp.ts`）。
- Produces: 一个 `E2E=1` 才运行的用例集，验证：Skill 在 `PUT` 返回时即对 SDK 可见、`DELETE` 返回时消失；个人 MCP 的请求头到达服务端；删除后下一次 `prepare` 把它从 SDK 移除。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; pnpm vitest run test/personal.e2e.test.ts test/token-persistence.e2e.test.ts`
- E2E（需要模型环境变量，与既有批次一致）：`$env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/tool-visibility.e2e.test.ts`

- [ ] **Step 1: 写 E2E 用例**

创建 `test/personal.e2e.test.ts`：

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { adaptSdk, createSdk, type Host, type Sdk } from "../src/host.ts";
import { openStore, type Store } from "../src/store.ts";
import { createWorkspaces } from "../src/workspace.ts";
import { createMcpAccess, type McpAccess } from "../src/mcp.ts";
import { createPersonal, type Personal } from "../src/personal.ts";
import { startFakeMcp } from "./fixtures/fake-mcp.ts";

const skill = (name: string) => `---\nname: ${name}\ndescription: probe\n---\nprobe\n`;

describe.skipIf(process.env.E2E !== "1")("personal MCP and Skills take effect against the real SDK", () => {
  let sdk: Sdk;
  let host: Host;
  let store: Store;
  let fake: Awaited<ReturnType<typeof startFakeMcp>>;
  let mcp: McpAccess;
  let personal: Personal;
  let directory: string;

  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "bv-personal-"));
    const skillsDir = join(root, "skills");
    await mkdir(skillsDir, { recursive: true });
    fake = await startFakeMcp();
    sdk = await createSdk({ isolatedHome: join(root, "home"), providers: {} });
    host = adaptSdk(sdk);
    store = openStore(":memory:");
    const key = randomBytes(32);
    const workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir, host });
    mcp = createMcpAccess({ host, store, oauth: { accessToken: async () => null } as any, key });
    personal = createPersonal({ store, key, mcp, workspaces, checkUrl: async () => {} });
    ({ directory } = await workspaces.provision("alice"));
  }, 60_000);

  afterAll(async () => {
    await host?.close();
    await fake?.close();
    store?.close();
  });

  it("makes a Skill visible when PUT returns and gone when DELETE returns", async () => {
    expect(await personal.putSkill("alice", "probe-skill", skill("probe-skill"))).toEqual({ kind: "ok" });
    expect(await host.skills.list(directory)).toContain("probe-skill");

    expect(await personal.putSkill("alice", "probe-skill", `${skill("probe-skill")}more\n`)).toEqual({ kind: "ok" });
    expect(await host.skills.list(directory)).toContain("probe-skill");

    await personal.deleteSkill("alice", "probe-skill");
    expect(await host.skills.list(directory)).not.toContain("probe-skill");
  }, 60_000);

  it("connects a personal MCP with its headers, then removes it from the host on the next prepare after DELETE", async () => {
    const result = await personal.putMcp("alice", "fake", {
      url: fake.url,
      headers: { Authorization: "Bearer p1" },
    });
    expect(result).toEqual({ kind: "ok", status: "connected" });
    expect(fake.seenAuthorization).toContain("Bearer p1");

    const names = async () => (await sdk.mcp.list({ location: { directory } })).data.map((s) => s.name);
    expect(await names()).toContain("fake");

    personal.deleteMcp("alice", "fake");
    expect(await mcp.prepare("alice", directory)).toEqual({ kind: "ready" });
    expect(await names()).not.toContain("fake");
  }, 60_000);
});
```

Expected: 文件通过类型检查；没有 `E2E=1` 时整组被跳过。

- [ ] **Step 2: 运行 E2E（真实 SDK）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; pnpm vitest run test/personal.e2e.test.ts
```

Expected: 两个用例通过。若 Skill 用例在 `DELETE` 后仍可见，或 MCP 用例在删除后 `names()` 仍含 `fake`，说明 Windows 上监听器对删除/重命名的反应、或 `mcp.remove` 后 `list` 仍列出该项（ADR-0003 的未验证点）与预期不符：停止，记录实际现象，向用户提议计划修订，不要放宽断言。

- [ ] **Step 3: 回归既有 E2E**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; pnpm vitest run test/token-persistence.e2e.test.ts
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/tool-visibility.e2e.test.ts
```

Expected: 两个文件通过；`tool-visibility` 的允许工具列表仍是 `["question", "skill"]`（`opencode.jsonc` 不再有 `mcp` 键后模型可见工具不变）。

- [ ] **Step 4: 全量类型检查与测试**

```bash
pnpm typecheck
pnpm test
```

Expected: typecheck 无报错；`pnpm test` 全部通过（E2E 用例在没有 `E2E=1` 时被跳过）。
