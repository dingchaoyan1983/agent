# 01: bv-agent 网关初始化与 MCP OAuth 初始化

**Goal:** 初始化 bv-agent 工程，实现一个 Koa 服务：按用户幂等初始化 Workspace，从公共目录同步 Skill，为需要 HTTP OAuth 的 MCP 完成授权码 + PKCE 流程并注入凭据，通过进程内 `@opencode/sdk` 运行会话，并以 UI Message Stream 输出。

**Architecture:** 单进程 Koa 服务。`store.ts`（node:sqlite）保存 MCP 登记、Workspace、加密 Credential、OAuth state 与 Session 归属。`workspace.ts` 生成 Workspace 的 `opencode.jsonc` 并同步 Skill。`oauth.ts` 持有授权与刷新。`host.ts` 封装进程内 OpenCode 宿主。`sessions.ts` 负责会话归属、并发控制、MCP 注入和流式转换。`app.ts` 把以上组合成 Koa 路由。数据流：请求 → `requireUser`（admin-token 校验）→ 服务层 → OpenCode 宿主 → 事件 → SSE。Token 只存在数据库（加密）和进程内 `mcp.add` 的 headers 中，不写入磁盘上的 `opencode.jsonc`。

**Tech Stack:** Node 24（`@opencode/sdk` 要求）、TypeScript、Koa、@koa/router、koa-bodyparser、zod 4、`node:sqlite`、`node:crypto`、`@opencode/sdk`、`ai`（UI Message Stream）、Vitest 4.1、tsx。

**Spec:** `C:\Users\daneding\projects\standard-api-frontend\docs\research\agent-skill-mcp-mapping-architecture.md` §8，以及本次 grilling 结论（`CONTEXT.md`、`docs/adr/0001`、`docs/adr/0002`）。

**Ticket:** 无（本地计划，保存于 `.scratch/bv-agent-gateway/plans/`）。

**Global Constraints:**

- 进程内运行 `@opencode/sdk`，不开启 HTTP 端口（ADR 0001）。
- 禁用 OpenCode 全部内置工具，只保留网关定义的能力（Q10）。
- MCP 只能来自数据库中管理员登记的条目，用户不能自填 URL 或 command（Q10）。
- OAuth 凭据由网关持有，加密存库，不落盘到 `opencode.jsonc`（ADR 0002，Q4）。
- 用户身份沿用 standard-api 的 admin-token，由后端校验（Q5）。
- 同一 Session 同时只允许一个 prompt，并发返回 409（Q11）。
- 公共 Skill 来自仓库 `skills/` 目录，同步到每个 Workspace 的 `.agents/skills/`（Q9）。
- 密钥只通过环境变量注入，模型 provider 与 model 白名单（Q7）。
- 流式协议使用 UI Message Stream v1，响应头 `x-vercel-ai-ui-message-stream: v1`（Q13）。
- 持久化使用 SQLite（Q6）。`engines.node` 为 `>=24`。
- 不手写 `opencode serve` 的任何调用。

**Checks:** 每个任务的检查命令统一为：

- `pnpm typecheck`（即 `tsc --noEmit`）
- `pnpm vitest run <文件>`
- 最后一个任务执行 `pnpm test`（完整测试套件）

**Assumptions（需要在执行前确认或由门禁验证）:**

- A1：`@opencode/sdk`、`ai` 的版本与原型一致（`^2.4.1`、`^7.0.181`）。
- A2：后端提供的当前用户接口为 `GET {BACKEND_ME_URL}`，携带 `Cookie: admin-token=...`，返回 `{ "id": string }`。若接口不同，只修改 Task 4。
- A3：需要 OAuth 的 MCP 使用公共客户端（PKCE，无 client secret）。
- A4：`node:sqlite` 在 Node 24.22 下可直接使用。若产生不可接受的警告或异常，改用 `better-sqlite3`，但需要单独说明。
- A5：MCP 登记第一版通过脚本 `scripts/register-mcp.ts` 写入数据库，不做管理界面或管理接口。

---

## Task 1: 工程骨架与配置

**Files:**

- Create: `package.json`
- Create: `tsconfig.json`
- Create: `src/config.ts`
- Create: `src/config.test.ts`
- Create: `skills/.gitkeep`
- Create: `.gitignore`

**Interfaces:**

- Produces: `loadConfig(env?: NodeJS.ProcessEnv): Config`，`Config` 含 `PORT`、`DATA_DIR`、`BACKEND_ME_URL`、`PUBLIC_BASE_URL`、`TOKEN_KEY`、`MODEL_PROVIDER`、`MODEL_ID`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/config.test.ts`

- [ ] **Step 1: 初始化 git 与包管理**

```powershell
cd C:\Users\daneding\projects\bv-agent
git init
corepack enable
pnpm -v
```

Expected: `git init` 成功；`pnpm -v` 输出 8.x 或更高版本。

- [ ] **Step 2: 写入 `package.json`**

```json
{
  "name": "bv-agent",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "tsx src/server.ts",
    "start": "tsx src/server.ts",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "register-mcp": "tsx scripts/register-mcp.ts",
    "gates": "tsx scripts/spike-gates.ts"
  }
}
```

Expected: 文件存在且为合法 JSON。

- [ ] **Step 3: 安装依赖**

```powershell
pnpm add koa @koa/router koa-bodyparser zod@^4 @opencode/sdk@^2.4.1 ai@^7.0.181
pnpm add -D typescript @types/node @types/koa @types/koa__router @types/koa-bodyparser vitest@^4.1 tsx
```

Expected: 安装成功，生成 `pnpm-lock.yaml`。

- [ ] **Step 4: 写入 `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src", "scripts", "test"]
}
```

Expected: `pnpm typecheck` 在没有源文件时也能退出（可能提示无输入，属正常）。

- [ ] **Step 5: 写入失败的配置测试**

```ts
// src/config.test.ts
import { describe, it, expect } from "vitest";
import { loadConfig } from "./config.ts";

const valid = {
  BACKEND_ME_URL: "http://backend.local/api/me",
  PUBLIC_BASE_URL: "http://localhost:4400",
  TOKEN_KEY: "a".repeat(64),
  MODEL_PROVIDER: "dmxapi",
  MODEL_ID: "deepseek-v4.1-flash-1017",
};

describe("loadConfig", () => {
  it("parses required values and applies defaults", () => {
    const config = loadConfig(valid);
    expect(config.PORT).toBe(4400);
    expect(config.DATA_DIR).toBe("./data");
  });

  it("rejects a TOKEN_KEY that is not 64 hex characters", () => {
    expect(() => loadConfig({ ...valid, TOKEN_KEY: "short" })).toThrow();
  });
});
```

- [ ] **Step 6: 运行测试，确认红**

```powershell
pnpm vitest run src/config.test.ts
```

Expected: 失败，原因是 `./config.ts` 不存在。

- [ ] **Step 7: 写入最小实现**

```ts
// src/config.ts
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(4400),
  DATA_DIR: z.string().default("./data"),
  BACKEND_ME_URL: z.url(),
  PUBLIC_BASE_URL: z.url(),
  TOKEN_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "TOKEN_KEY 需要 64 位十六进制字符"),
  MODEL_PROVIDER: z.string().min(1),
  MODEL_ID: z.string().min(1),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => schema.parse(env);
```

- [ ] **Step 8: 运行测试，确认绿**

```powershell
pnpm vitest run src/config.test.ts
pnpm typecheck
```

Expected: 两条命令都通过。

- [ ] **Step 9: 写入 `.gitignore` 与占位目录**

```gitignore
node_modules
data
dist
.env
```

Expected: `data/` 不进入版本库；`skills/.gitkeep` 保留公共 Skill 目录。

---

## Task 2: 数据层（node:sqlite）

**Files:**

- Create: `src/store.ts`
- Create: `src/store.test.ts`

**Interfaces:**

- Produces:

```ts
export type OAuthConfig = { authorizationUrl: string; tokenUrl: string; clientId: string; scopes?: string };
export type McpServer = { name: string; url: string; oauth: OAuthConfig | null };
export function openStore(path: string): Store;
```

- `Store` 的方法：`close()`、`addMcpServer(s: McpServer)`、`listMcpServers(): McpServer[]`、`getWorkspace(userId): string | undefined`、`saveWorkspace(userId, directory)`、`saveState(s: { state; userId; server; verifier })`、`takeState(state): { userId; server; verifier } | undefined`、`getCredential(userId, server): string | undefined`、`saveCredential(userId, server, ciphertext)`、`saveSession(sessionId, userId)`、`sessionOwner(sessionId): string | undefined`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/store.test.ts`

- [ ] **Step 1: 写入失败的测试**

```ts
// src/store.test.ts
import { describe, it, expect } from "vitest";
import { openStore } from "./store.ts";

describe("store", () => {
  it("round-trips MCP servers with and without OAuth config", () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "plain", url: "http://a", oauth: null });
    store.addMcpServer({
      name: "secure",
      url: "http://b",
      oauth: { authorizationUrl: "http://auth", tokenUrl: "http://token", clientId: "cid" },
    });
    expect(store.listMcpServers()).toEqual([
      { name: "plain", url: "http://a", oauth: null },
      { name: "secure", url: "http://b", oauth: { authorizationUrl: "http://auth", tokenUrl: "http://token", clientId: "cid" } },
    ]);
    store.close();
  });

  it("consumes an OAuth state exactly once", () => {
    const store = openStore(":memory:");
    store.saveState({ state: "s1", userId: "alice", server: "secure", verifier: "v" });
    expect(store.takeState("s1")).toEqual({ userId: "alice", server: "secure", verifier: "v" });
    expect(store.takeState("s1")).toBeUndefined();
    store.close();
  });

  it("records session ownership", () => {
    const store = openStore(":memory:");
    store.saveSession("ses_1", "alice");
    expect(store.sessionOwner("ses_1")).toBe("alice");
    expect(store.sessionOwner("ses_x")).toBeUndefined();
    store.close();
  });
});
```

- [ ] **Step 2: 运行测试，确认红**

```powershell
pnpm vitest run src/store.test.ts
```

Expected: 失败，原因是 `./store.ts` 不存在。

- [ ] **Step 3: 写入实现**

```ts
// src/store.ts
import { DatabaseSync } from "node:sqlite";

export type OAuthConfig = { authorizationUrl: string; tokenUrl: string; clientId: string; scopes?: string };
export type McpServer = { name: string; url: string; oauth: OAuthConfig | null };
export type PendingState = { userId: string; server: string; verifier: string };

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, oauth_json TEXT);
    CREATE TABLE IF NOT EXISTS workspaces (user_id TEXT PRIMARY KEY, directory TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS credentials (user_id TEXT NOT NULL, server TEXT NOT NULL, ciphertext TEXT NOT NULL, PRIMARY KEY (user_id, server));
    CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, user_id TEXT NOT NULL, server TEXT NOT NULL, verifier TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  `);
  const run = (sql: string) => db.prepare(sql);

  return {
    close: () => db.close(),
    addMcpServer: (s: McpServer) =>
      run("INSERT OR REPLACE INTO mcp_servers (name, url, oauth_json) VALUES (?, ?, ?)").run(
        s.name,
        s.url,
        s.oauth ? JSON.stringify(s.oauth) : null,
      ),
    listMcpServers: (): McpServer[] =>
      run("SELECT name, url, oauth_json FROM mcp_servers ORDER BY name")
        .all()
        .map((r) => ({
          name: r.name as string,
          url: r.url as string,
          oauth: r.oauth_json ? (JSON.parse(r.oauth_json as string) as OAuthConfig) : null,
        })),
    getWorkspace: (userId: string) =>
      run("SELECT directory FROM workspaces WHERE user_id = ?").get(userId)?.directory as string | undefined,
    saveWorkspace: (userId: string, directory: string) =>
      run("INSERT OR REPLACE INTO workspaces (user_id, directory) VALUES (?, ?)").run(userId, directory),
    saveState: (s: PendingState & { state: string }) =>
      run("INSERT INTO oauth_states (state, user_id, server, verifier) VALUES (?, ?, ?, ?)").run(
        s.state,
        s.userId,
        s.server,
        s.verifier,
      ),
    takeState: (state: string): PendingState | undefined => {
      const row = run("SELECT user_id, server, verifier FROM oauth_states WHERE state = ?").get(state);
      if (!row) return undefined;
      run("DELETE FROM oauth_states WHERE state = ?").run(state);
      return { userId: row.user_id as string, server: row.server as string, verifier: row.verifier as string };
    },
    getCredential: (userId: string, server: string) =>
      run("SELECT ciphertext FROM credentials WHERE user_id = ? AND server = ?").get(userId, server)?.ciphertext as
        | string
        | undefined,
    saveCredential: (userId: string, server: string, ciphertext: string) =>
      run("INSERT OR REPLACE INTO credentials (user_id, server, ciphertext) VALUES (?, ?, ?)").run(
        userId,
        server,
        ciphertext,
      ),
    saveSession: (sessionId: string, userId: string) =>
      run("INSERT INTO sessions (session_id, user_id) VALUES (?, ?)").run(sessionId, userId),
    sessionOwner: (sessionId: string) =>
      run("SELECT user_id FROM sessions WHERE session_id = ?").get(sessionId)?.user_id as string | undefined,
  };
}

export type Store = ReturnType<typeof openStore>;
```

- [ ] **Step 4: 运行测试，确认绿**

```powershell
pnpm vitest run src/store.test.ts
pnpm typecheck
```

Expected: 测试通过。若 `node:sqlite` 输出 ExperimentalWarning，记录到 A4，不视为失败。

---

## Task 3: 凭据加密

**Files:**

- Create: `src/crypto.ts`
- Create: `src/crypto.test.ts`

**Interfaces:**

- Produces: `encrypt(key: Buffer, plain: string): string`，`decrypt(key: Buffer, payload: string): string`。`key` 为 32 字节。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/crypto.test.ts`

- [ ] **Step 1: 写入失败的测试**

```ts
// src/crypto.test.ts
import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { encrypt, decrypt } from "./crypto.ts";

const key = randomBytes(32);

describe("crypto", () => {
  it("round-trips plaintext", () => {
    expect(decrypt(key, encrypt(key, "secret-token"))).toBe("secret-token");
  });

  it("rejects tampered ciphertext", () => {
    const payload = encrypt(key, "secret-token");
    const tampered = payload.slice(0, -2) + (payload.endsWith("AA") ? "BB" : "AA");
    expect(() => decrypt(key, tampered)).toThrow();
  });

  it("uses a fresh IV for each call", () => {
    expect(encrypt(key, "x")).not.toBe(encrypt(key, "x"));
  });
});
```

- [ ] **Step 2: 运行测试，确认红**

```powershell
pnpm vitest run src/crypto.test.ts
```

Expected: 失败，原因是 `./crypto.ts` 不存在。

- [ ] **Step 3: 写入实现**

```ts
// src/crypto.ts
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function encrypt(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

export function decrypt(key: Buffer, payload: string): string {
  const [iv, tag, data] = payload.split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
```

- [ ] **Step 4: 运行测试，确认绿**

```powershell
pnpm vitest run src/crypto.test.ts
pnpm typecheck
```

Expected: 三条用例通过。

---

## Task 4: 鉴权中间件

**Files:**

- Create: `src/auth.ts`
- Create: `src/auth.test.ts`

**Interfaces:**

- Produces:
  - `createVerifier(meUrl: string, fetchImpl?: typeof fetch): (adminToken: string) => Promise<{ userId: string } | null>`
  - `requireUser(verify): Koa.Middleware`，成功后 `ctx.state.userId` 有值。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/auth.test.ts`

- [ ] **Step 1: 写入失败的测试**

```ts
// src/auth.test.ts
import { describe, it, expect } from "vitest";
import { createVerifier } from "./auth.ts";

const fakeFetch = (status: number, body: unknown) => {
  const calls: { url: string; cookie: string | null }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, cookie: new Headers(init?.headers).get("cookie") });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { impl, calls };
};

describe("createVerifier", () => {
  it("sends the admin-token cookie and returns the user id", async () => {
    const { impl, calls } = fakeFetch(200, { id: "alice" });
    const verify = createVerifier("http://backend/api/me", impl);
    expect(await verify("tok")).toEqual({ userId: "alice" });
    expect(calls[0]).toEqual({ url: "http://backend/api/me", cookie: "admin-token=tok" });
  });

  it("returns null for a rejected token", async () => {
    const verify = createVerifier("http://backend/api/me", fakeFetch(401, {}).impl);
    expect(await verify("bad")).toBeNull();
  });

  it("returns null when the backend response has no string id", async () => {
    const verify = createVerifier("http://backend/api/me", fakeFetch(200, { id: 1 }).impl);
    expect(await verify("tok")).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试，确认红**

```powershell
pnpm vitest run src/auth.test.ts
```

Expected: 失败，原因是 `./auth.ts` 不存在。

- [ ] **Step 3: 写入实现**

```ts
// src/auth.ts
import type { Middleware } from "koa";
import { z } from "zod";

export type Verify = (adminToken: string) => Promise<{ userId: string } | null>;

const MeResponse = z.object({ id: z.string().min(1) });

export function createVerifier(meUrl: string, fetchImpl: typeof fetch = fetch): Verify {
  return async (adminToken) => {
    const res = await fetchImpl(meUrl, { headers: { cookie: `admin-token=${adminToken}` } });
    if (!res.ok) return null;
    const parsed = MeResponse.safeParse(await res.json());
    return parsed.success ? { userId: parsed.data.id } : null;
  };
}

export const requireUser =
  (verify: Verify): Middleware =>
  async (ctx, next) => {
    const token = ctx.cookies.get("admin-token");
    const user = token ? await verify(token) : null;
    if (!user) {
      ctx.status = 401;
      ctx.body = { error: "unauthorized" };
      return;
    }
    ctx.state.userId = user.userId;
    await next();
  };
```

- [ ] **Step 4: 运行测试，确认绿**

```powershell
pnpm vitest run src/auth.test.ts
pnpm typecheck
```

Expected: 三条用例通过。若 Koa 的 `Middleware` 类型与 `ctx.state` 不兼容，按类型错误提示补充 `ctx.state` 声明，不改变逻辑。

---

## Task 5: Workspace 初始化

**Files:**

- Create: `src/workspace.ts`
- Create: `src/workspace.test.ts`

**Interfaces:**

- Consumes: `Store`（Task 2）
- Produces:
  - `createWorkspaces(deps: { store: Store; rootDir: string; skillsDir: string }): { provision(userId: string): Promise<{ directory: string }> }`
  - 导出 `isSafeUserId(userId: string): boolean`。

规则：

- `opencode.jsonc` 只包含 `auth` 为 `none` 的 MCP（即 `oauth === null`）。OAuth 的 MCP 在会话运行时通过 `mcp.add` 注入，token 不落盘。
- 公共 Skill 从 `skillsDir` 复制到 `<directory>/.agents/skills/`。
- 幂等：重复调用覆盖配置与 Skill，不产生重复记录。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/workspace.test.ts`

- [ ] **Step 1: 写入失败的测试**

```ts
// src/workspace.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "./store.ts";
import { createWorkspaces, isSafeUserId } from "./workspace.ts";

let root: string;
let skillsDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bv-ws-"));
  skillsDir = join(root, "skills");
  await mkdir(join(skillsDir, "demo"), { recursive: true });
  await writeFile(join(skillsDir, "demo", "SKILL.md"), "---\nname: demo\ndescription: d\n---\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("workspace provisioning", () => {
  it("writes only public MCP servers and copies skills", async () => {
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
    expect(await readdir(join(directory, ".agents", "skills"))).toEqual(["demo"]);
    expect(store.getWorkspace("alice")).toBe(directory);
    store.close();
  });

  it("rejects user ids that could escape the root directory", () => {
    expect(isSafeUserId("alice")).toBe(true);
    expect(isSafeUserId("../etc")).toBe(false);
    expect(isSafeUserId("a/b")).toBe(false);
  });
});
```

- [ ] **Step 2: 运行测试，确认红**

```powershell
pnpm vitest run src/workspace.test.ts
```

Expected: 失败，原因是 `./workspace.ts` 不存在。

- [ ] **Step 3: 写入实现**

```ts
// src/workspace.ts
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "./store.ts";

export const isSafeUserId = (userId: string) => /^[A-Za-z0-9_-]{1,64}$/.test(userId);

export function createWorkspaces(deps: { store: Store; rootDir: string; skillsDir: string }) {
  return {
    async provision(userId: string): Promise<{ directory: string }> {
      if (!isSafeUserId(userId)) throw new Error("非法的用户 ID");
      const directory = join(deps.rootDir, userId);
      await mkdir(directory, { recursive: true });

      const servers = Object.fromEntries(
        deps.store
          .listMcpServers()
          .filter((s) => s.oauth === null)
          .map((s) => [s.name, { type: "remote", url: s.url }]),
      );
      await writeFile(join(directory, "opencode.jsonc"), JSON.stringify({ mcp: { servers } }, null, 2));

      await cp(deps.skillsDir, join(directory, ".agents", "skills"), { recursive: true, force: true });
      deps.store.saveWorkspace(userId, directory);
      return { directory };
    },
  };
}
```

注意：`cp` 会把 `skills/.gitkeep` 也复制过去。测试的 Skill 目录中没有该文件，因此不影响测试。实际同步时过滤非目录项，见 Step 5。

- [ ] **Step 4: 运行测试，确认绿**

```powershell
pnpm vitest run src/workspace.test.ts
pnpm typecheck
```

Expected: 两条用例通过。

- [ ] **Step 5: 过滤 `.gitkeep`，保持 Skill 目录干净**

把 `cp` 替换为只复制子目录：

```ts
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
```

在 `provision` 中替换复制逻辑：

```ts
const entries = await readdir(deps.skillsDir, { withFileTypes: true });
const dirs = entries.filter((e) => e.isDirectory());
await mkdir(join(directory, ".agents", "skills"), { recursive: true });
await Promise.all(
  dirs.map((e) =>
    cp(join(deps.skillsDir, e.name), join(directory, ".agents", "skills", e.name), { recursive: true, force: true }),
  ),
);
```

Expected: `pnpm vitest run src/workspace.test.ts` 仍然通过；`skills/.gitkeep` 不会出现在 Workspace 中。

---

## Task 6: MCP OAuth（授权码 + PKCE + 刷新）

**Files:**

- Create: `src/oauth.ts`
- Create: `src/oauth.test.ts`

**Interfaces:**

- Consumes: `Store`、`McpServer`、`OAuthConfig`（Task 2），`encrypt` / `decrypt`（Task 3）
- Produces:

```ts
export function createOAuth(deps: {
  store: Store;
  key: Buffer;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): {
  start(userId: string, serverName: string): string;                 // 返回授权链接
  complete(state: string, code: string): Promise<{ userId: string; server: string }>;
  accessToken(userId: string, serverName: string): Promise<string | null>;
};
```

- `start` 必须写入 `code_challenge`（S256）与 `resource` 参数。
- `complete` 的 state 只能使用一次，失效或不存在时抛错。
- `accessToken` 在过期前 60 秒内用 refresh token 续期。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/oauth.test.ts`

- [ ] **Step 1: 写入失败的测试**

```ts
// src/oauth.test.ts
import { describe, it, expect } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createOAuth } from "./oauth.ts";

const key = randomBytes(32);

function setup(tokenResponses: Record<string, unknown>[]) {
  const store = openStore(":memory:");
  store.addMcpServer({
    name: "secure",
    url: "http://mcp.local/mcp",
    oauth: { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" },
  });
  const bodies: URLSearchParams[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    bodies.push(new URLSearchParams(init?.body as string));
    return new Response(JSON.stringify(tokenResponses.shift()), { status: 200 });
  }) as typeof fetch;
  let now = 1_000_000;
  const oauth = createOAuth({
    store,
    key,
    redirectUri: "http://localhost:4400/oauth/callback",
    fetchImpl,
    now: () => now,
  });
  return { store, oauth, bodies, advance: (ms: number) => (now += ms) };
}

describe("createOAuth", () => {
  it("builds an authorization URL with PKCE S256 and resource", () => {
    const { oauth, store } = setup([]);
    const url = new URL(oauth.start("alice", "secure"));
    const state = url.searchParams.get("state")!;
    const pending = store.takeState(state)!;
    const expected = createHash("sha256").update(pending.verifier).digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(expected);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe("http://mcp.local/mcp");
  });

  it("exchanges the code, stores the credential encrypted, and rejects a reused state", async () => {
    const { oauth, store, bodies } = setup([{ access_token: "AT1", refresh_token: "RT1", expires_in: 3600 }]);
    const url = new URL(oauth.start("alice", "secure"));
    store.saveState({ state: "fixed", userId: "alice", server: "secure", verifier: "v1" });
    await oauth.complete("fixed", "code-1");
    expect(bodies[0].get("grant_type")).toBe("authorization_code");
    expect(bodies[0].get("code_verifier")).toBe("v1");
    expect(store.getCredential("alice", "secure")).not.toContain("AT1");
    await expect(oauth.complete("fixed", "code-1")).rejects.toThrow("invalid or expired state");
    expect(url.origin).toBe("http://auth.local");
  });

  it("returns the stored access token and refreshes it near expiry", async () => {
    const { oauth, store, bodies, advance } = setup([
      { access_token: "AT1", refresh_token: "RT1", expires_in: 3600 },
      { access_token: "AT2", expires_in: 3600 },
    ]);
    store.saveState({ state: "s", userId: "alice", server: "secure", verifier: "v" });
    await oauth.complete("s", "c");
    expect(await oauth.accessToken("alice", "secure")).toBe("AT1");
    advance(3600 * 1000 - 30_000);
    expect(await oauth.accessToken("alice", "secure")).toBe("AT2");
    expect(bodies[1].get("grant_type")).toBe("refresh_token");
    expect(bodies[1].get("refresh_token")).toBe("RT1");
  });

  it("returns null when the user has no credential", async () => {
    const { oauth } = setup([]);
    expect(await oauth.accessToken("bob", "secure")).toBeNull();
  });
});
```

- [ ] **Step 2: 运行测试，确认红**

```powershell
pnpm vitest run src/oauth.test.ts
```

Expected: 失败，原因是 `./oauth.ts` 不存在。

- [ ] **Step 3: 写入实现**

```ts
// src/oauth.ts
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { McpServer, OAuthConfig, Store } from "./store.ts";
import { decrypt, encrypt } from "./crypto.ts";

const TokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().positive().optional(),
});

type Stored = { access: string; refresh?: string; expiresAt?: number };
type OAuthServer = McpServer & { oauth: OAuthConfig };

export function createOAuth(deps: {
  store: Store;
  key: Buffer;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;

  const oauthServer = (name: string): OAuthServer => {
    const server = deps.store.listMcpServers().find((s) => s.name === name);
    if (!server?.oauth) throw new Error(`MCP ${name} 未配置 OAuth`);
    return server as OAuthServer;
  };

  const exchange = async (server: OAuthServer, body: Record<string, string>): Promise<Stored> => {
    const res = await fetchImpl(server.oauth.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: server.oauth.clientId, resource: server.url, ...body }),
    });
    if (!res.ok) throw new Error(`token endpoint responded ${res.status}`);
    const token = TokenResponse.parse(await res.json());
    return {
      access: token.access_token,
      refresh: token.refresh_token,
      expiresAt: token.expires_in ? now() + token.expires_in * 1000 : undefined,
    };
  };

  const save = (userId: string, server: string, cred: Stored) =>
    deps.store.saveCredential(userId, server, encrypt(deps.key, JSON.stringify(cred)));

  return {
    start(userId: string, serverName: string): string {
      const server = oauthServer(serverName);
      const state = randomBytes(16).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      deps.store.saveState({ state, userId, server: serverName, verifier });

      const url = new URL(server.oauth.authorizationUrl);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: server.oauth.clientId,
        redirect_uri: deps.redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: server.url,
        ...(server.oauth.scopes ? { scope: server.oauth.scopes } : {}),
      }).toString();
      return url.toString();
    },

    async complete(state: string, code: string): Promise<{ userId: string; server: string }> {
      const pending = deps.store.takeState(state);
      if (!pending) throw new Error("invalid or expired state");
      const server = oauthServer(pending.server);
      const cred = await exchange(server, {
        grant_type: "authorization_code",
        code,
        redirect_uri: deps.redirectUri,
        code_verifier: pending.verifier,
      });
      save(pending.userId, pending.server, cred);
      return { userId: pending.userId, server: pending.server };
    },

    async accessToken(userId: string, serverName: string): Promise<string | null> {
      const raw = deps.store.getCredential(userId, serverName);
      if (!raw) return null;
      const cred = JSON.parse(decrypt(deps.key, raw)) as Stored;
      if (!cred.expiresAt || cred.expiresAt - now() > 60_000) return cred.access;
      if (!cred.refresh) return null;
      const refreshed = await exchange(oauthServer(serverName), {
        grant_type: "refresh_token",
        refresh_token: cred.refresh,
      });
      save(userId, serverName, { ...refreshed, refresh: refreshed.refresh ?? cred.refresh });
      return refreshed.access;
    },
  };
}
```

- [ ] **Step 4: 运行测试，确认绿**

```powershell
pnpm vitest run src/oauth.test.ts
pnpm typecheck
```

Expected: 四条用例通过。

---

## Task 7: OpenCode 宿主与 spike 门禁

**Files:**

- Create: `src/host.ts`
- Create: `scripts/spike-gates.ts`
- Create: `test/fixtures/fake-mcp.ts`

**Interfaces:**

- Produces:
  - `createHost(): Promise<Host>`，其中 `Host = Awaited<ReturnType<typeof OpenCode.create>>`。
  - `startFakeMcp(): Promise<{ url: string; seenAuthorization: string[]; close(): Promise<void> }>`，用于门禁与端到端测试。

**门禁规则（必须先执行，全部通过才能继续 Task 8）：**

- G0：全局 MCP 不泄漏到 Workspace。断言 `mcp.list` 的结果不含 `gitlab`、`jenkins`、`playwright`、`codegraph`。
- G1：`mcp.add` 通过 `headers` 注入 Bearer token，假 MCP 服务能收到 `Authorization: Bearer t1`。
- G2：内置工具不可用（人工检查，见 Step 5）。
- G3：Workspace 的 `.agents/skills/` 中的 Skill 能被模型识别（断言回复包含 Skill 名称）。
- G4：对同一 server 重复 `mcp.add` 不抛错。
- G5：重启 host 后，用同一 `database` 路径的会话仍可 prompt。

任一门禁失败：停止执行，回到 ADR 0001 的回退判断，由用户决定。不得跳过门禁直接实现 Task 8。

**Checks:**

- `pnpm typecheck`
- `pnpm gates`（门禁脚本，需要 `DMXAPI_API_KEY` 与 `NODE_USE_SYSTEM_CA=1`，在公司网络下运行）

- [ ] **Step 1: 写入 `src/host.ts`**

```ts
// src/host.ts
import { OpenCode } from "@opencode/sdk";

export type Host = Awaited<ReturnType<typeof OpenCode.create>>;

export function createHost(options: { databasePath?: string } = {}): Promise<Host> {
  return OpenCode.create({
    log: { level: "warn", emit: (entry) => console.error(entry.message, entry.attributes ?? "") },
    ...(options.databasePath ? { database: { path: options.databasePath } } : {}),
  });
}
```

Expected: `pnpm typecheck` 通过。`database` 选项名来自 spike 计划（`database.path`，README 已提及），G5 会验证；若类型不符，以类型定义为准修改这一处。

- [ ] **Step 2: 写入假 MCP 服务（门禁与端到端共用）**

```ts
// test/fixtures/fake-mcp.ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function startFakeMcp() {
  const seenAuthorization: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.headers.authorization) seenAuthorization.push(req.headers.authorization);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const msg = raw ? JSON.parse(raw) : {};
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      msg.method === "initialize"
        ? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } }
        : msg.method === "tools/list"
          ? { tools: [] }
          : {};
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    seenAuthorization,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
```

Expected: 文件可被 `pnpm typecheck` 编译。

- [ ] **Step 3: 写入门禁脚本 `scripts/spike-gates.ts`**

```ts
// scripts/spike-gates.ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost } from "../src/host.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

const assert = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(`门禁失败：${msg}`);
  console.log(`通过：${msg}`);
};

const dir = await mkdtemp(join(tmpdir(), "bv-gate-"));
const model = { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! };
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify({ mcp: { servers: {} } }));
await mkdir(join(dir, ".agents", "skills", "gate-skill"), { recursive: true });
await writeFile(
  join(dir, ".agents", "skills", "gate-skill", "SKILL.md"),
  "---\nname: gate-skill\ndescription: 门禁测试用 skill\n---\n仅用于门禁。\n",
);

const dbPath = join(dir, "sessions.db");
const host = await createHost({ databasePath: dbPath });
const fake = await startFakeMcp();

try {
  const list = JSON.stringify(await host.mcp.list({ location: { directory: dir } }));
  for (const leaked of ["gitlab", "jenkins", "playwright", "codegraph"]) {
    assert(!list.includes(leaked), `G0 全局 MCP 未泄漏：${leaked}`);
  }

  await host.mcp.add({
    server: "oauth-fake",
    location: { directory: dir },
    config: { type: "remote", url: fake.url, headers: { Authorization: "Bearer t1" } },
  });
  await host.mcp.connect({ server: "oauth-fake", location: { directory: dir } });
  await new Promise((r) => setTimeout(r, 2000));
  assert(fake.seenAuthorization.includes("Bearer t1"), "G1 mcp.add headers 注入 Bearer token");

  await host.mcp.add({
    server: "oauth-fake",
    location: { directory: dir },
    config: { type: "remote", url: fake.url, headers: { Authorization: "Bearer t2" } },
  });
  assert(true, "G4 重复 mcp.add 不抛错");

  const session = await host.sessions.create({ location: { directory: dir }, title: "gate", model });
  const reply: string[] = [];
  const pump = (async () => {
    for await (const event of host.events.subscribe()) {
      if (event.data?.sessionID !== session.id) continue;
      if (event.type === "session.text.delta") reply.push(event.data.delta);
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  })();
  await host.sessions.prompt({ sessionID: session.id, text: "请列出你可用的 skill 名称。" });
  await pump;
  assert(reply.join("").includes("gate-skill"), "G3 Workspace 中的 Skill 可被模型识别");

  await host.close();
  const restarted = await createHost({ databasePath: dbPath });
  try {
    await restarted.sessions.prompt({ sessionID: session.id, text: "ping" });
    assert(true, "G5 重启后同一 database 下的会话仍可 prompt");
  } finally {
    await restarted.close();
  }
} finally {
  await fake.close();
}

console.log("G2 需人工检查：提示'列出你能用的工具'，回复中不得出现 bash、edit、read、write、glob、grep。");
```

Expected: 输出 G0、G1、G4、G3、G5 的"通过"行。G2 需要人工确认。任一断言抛错即为门禁失败。

- [ ] **Step 4: 运行门禁**

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
$env:MODEL_PROVIDER = 'dmxapi'
$env:MODEL_ID = 'deepseek-v4.1-flash-1017'
pnpm gates
```

Expected: 五个断言通过，并打印 G2 提示。若 `host.close` 方法不存在，改用 SDK 类型定义中的关闭方法，只改这一处。

- [ ] **Step 5: 人工确认 G2（禁用内置工具）**

内置工具禁用的配置键尚未核对。在 `workspace.ts` 写入的 `opencode.jsonc` 中，先尝试禁用配置。以 SDK 类型定义为准确认键名，然后在 Workspace 中以 `DEBUG_EVENTS` 方式手动提问。

Expected: 回复中不出现 `bash`、`edit`、`read`、`write`、`glob`、`grep`。若做不到，停止执行，回到 ADR 0001。

---

## Task 8: 会话服务、UI Message Stream 与 Koa 路由

**Files:**

- Create: `src/sessions.ts`
- Create: `src/sse.ts`
- Create: `src/app.ts`
- Create: `src/app.test.ts`

**Interfaces:**

- Consumes: `Host`（Task 7）、`Store`（Task 2）、`OAuth`（Task 6）、`Workspaces`（Task 5）、`Verify`（Task 4）、`Config`（Task 1）
- Produces:
  - `createSessions(deps)`：`create(userId): Promise<string>`、`isBusy(id): boolean`、`missingAuth(userId): string[]`、`stream(userId, sessionId, text, signal): ReadableStream`
  - `createApp(deps): Koa`

**路由：**

- `POST /workspace`：初始化当前用户的 Workspace（幂等）。返回 `{ directory }`。
- `GET /oauth/:server/start`：返回 `{ authorizationUrl }`。
- `GET /oauth/callback?code&state`：完成授权，返回 HTML。
- `POST /sessions`：创建会话，返回 `{ sessionId }`。
- `POST /sessions/:id/messages`：body `{ text }`。会话不属于当前用户返回 404；会话忙返回 409；缺少授权的 OAuth MCP 返回 428；成功则输出 UI Message Stream。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 写入 `src/sse.ts`（UI Message Stream 工具）**

```ts
// src/sse.ts
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";

export type TextEvent = { type: string; sessionID?: string; id?: string; data?: any };

export function textStream(
  runPrompt: (write: (chunk: unknown) => void) => Promise<void>,
): Response {
  return createUIMessageStreamResponse({
    stream: createUIMessageStream({
      execute: async ({ writer }) => {
        await runPrompt((chunk) => writer.write(chunk as never));
      },
      onError: (err) => String((err as Error)?.message ?? err),
    }),
  });
}
```

Expected: `pnpm typecheck` 通过。`createUIMessageStreamResponse` 返回的 `Response` 的 `headers` 与 `body` 由 Koa 路由复制到响应中。

- [ ] **Step 2: 写入 `src/sessions.ts`**

```ts
// src/sessions.ts
import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";
import { textStream } from "./sse.ts";

type OAuth = ReturnType<typeof createOAuth>;

export function createSessions(deps: {
  host: Host;
  store: Store;
  oauth: OAuth;
  model: { providerID: string; id: string };
  directoryOf: (userId: string) => string | undefined;
}) {
  const running = new Set<string>();

  const missingAuth = async (userId: string) => {
    const out: string[] = [];
    for (const s of deps.store.listMcpServers().filter((s) => s.oauth)) {
      if (!(await deps.oauth.accessToken(userId, s.name))) out.push(s.name);
    }
    return out;
  };

  const registerOAuthServers = async (userId: string, directory: string) => {
    for (const s of deps.store.listMcpServers().filter((s) => s.oauth)) {
      const token = (await deps.oauth.accessToken(userId, s.name))!;
      await deps.host.mcp.add({
        server: s.name,
        location: { directory },
        config: { type: "remote", url: s.url, headers: { Authorization: `Bearer ${token}` } },
      });
      await deps.host.mcp.connect({ server: s.name, location: { directory } });
    }
  };

  return {
    async create(userId: string): Promise<string> {
      const directory = deps.directoryOf(userId);
      if (!directory) throw new Error("请先初始化 Workspace");
      const session = await deps.host.sessions.create({ location: { directory }, title: "chat", model: deps.model });
      deps.store.saveSession(session.id, userId);
      return session.id;
    },

    isBusy: (sessionId: string) => running.has(sessionId),

    missingAuth,

    stream(userId: string, sessionId: string, text: string, signal: AbortSignal): Response {
      const directory = deps.directoryOf(userId)!;
      return textStream(async (write) => {
        running.add(sessionId);
        const events = deps.host.events.subscribe({ signal })[Symbol.asyncIterator]();
        let textId: string | null = null;
        try {
          await registerOAuthServers(userId, directory);
          const pump = (async () => {
            for (;;) {
              const { value: event, done } = await events.next();
              if (done) break;
              if (event.data?.sessionID !== sessionId) continue;
              if (event.type === "session.text.started") {
                textId = event.id;
                write({ type: "text-start", id: textId });
              } else if (event.type === "session.text.delta") {
                write({ type: "text-delta", id: textId, delta: event.data.delta });
              } else if (event.type === "session.text.ended") {
                write({ type: "text-end", id: textId });
              } else if (event.type === "session.step.failed" || event.type === "session.execution.failed") {
                write({ type: "error", errorText: JSON.stringify(event.data?.error ?? event.data) });
              }
              if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
            }
          })();
          await deps.host.sessions.prompt({ sessionID: sessionId, text });
          await pump;
        } finally {
          await events.return?.();
          running.delete(sessionId);
        }
      });
    },
  };
}
```

注意：`events.next()` 在 `prompt` 之前已经开始等待，避免漏掉事件。`stream` 需要在路由层先检查 busy、owner 与 missingAuth，见 Step 4。

- [ ] **Step 3: 写入失败的路由测试**

```ts
// src/app.test.ts
import { describe, it, expect } from "vitest";
import { createApp } from "./app.ts";

const deps = (over: Partial<Parameters<typeof createApp>[0]> = {}) =>
  ({
    verify: async (t: string) => (t === "good" ? { userId: "alice" } : null),
    workspaces: { provision: async (userId: string) => ({ directory: `/ws/${userId}` }) },
    oauth: {
      start: (_u: string, s: string) => `http://auth.local/authorize?server=${s}`,
      complete: async () => ({ userId: "alice", server: "secure" }),
      accessToken: async () => "AT",
    },
    sessions: {
      create: async () => "ses_1",
      isBusy: () => false,
      missingAuth: async () => [],
      stream: () => new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }),
    },
    store: { sessionOwner: (id: string) => (id === "ses_1" ? "alice" : undefined) },
    ...over,
  }) as unknown as Parameters<typeof createApp>[0];

async function withServer<T>(app: ReturnType<typeof createApp>, fn: (base: string) => Promise<T>) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    return await fn(base);
  } finally {
    server.close();
  }
}

describe("routes", () => {
  it("rejects requests without a valid admin-token", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/workspace`, { method: "POST" });
      expect(res.status).toBe(401);
    });
  });

  it("provisions the workspace for the authenticated user", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/workspace`, { method: "POST", headers: { cookie: "admin-token=good" } });
      expect(await res.json()).toEqual({ directory: "/ws/alice" });
    });
  });

  it("returns 404 for a session owned by someone else", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await fetch(`${base}/sessions/ses_x/messages`, {
        method: "POST",
        headers: { cookie: "admin-token=good", "content-type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      });
      expect(res.status).toBe(404);
    });
  });

  it("returns 428 with the servers that still need authorization", async () => {
    const app = createApp(deps({ sessions: { ...deps().sessions, missingAuth: async () => ["secure"] } as any }));
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/messages`, {
        method: "POST",
        headers: { cookie: "admin-token=good", "content-type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      });
      expect(res.status).toBe(428);
      expect(await res.json()).toEqual({ error: "authorization required", servers: ["secure"] });
    });
  });

  it("returns 409 when the session is busy", async () => {
    const app = createApp(deps({ sessions: { ...deps().sessions, isBusy: () => true } as any }));
    await withServer(app, async (base) => {
      const res = await fetch(`${base}/sessions/ses_1/messages`, {
        method: "POST",
        headers: { cookie: "admin-token=good", "content-type": "application/json" },
        body: JSON.stringify({ text: "hi" }),
      });
      expect(res.status).toBe(409);
    });
  });
});
```

- [ ] **Step 4: 运行测试，确认红**

```powershell
pnpm vitest run src/app.test.ts
```

Expected: 失败，原因是 `./app.ts` 不存在。

- [ ] **Step 5: 写入 `src/app.ts`**

```ts
// src/app.ts
import Koa from "koa";
import Router from "@koa/router";
import bodyParser from "koa-bodyparser";
import { Readable } from "node:stream";
import { z } from "zod";
import { requireUser, type Verify } from "./auth.ts";
import type { Store } from "./store.ts";

const MessageBody = z.object({ text: z.string().min(1) });

export function createApp(deps: {
  verify: Verify;
  workspaces: { provision(userId: string): Promise<{ directory: string }> };
  oauth: {
    start(userId: string, server: string): string;
    complete(state: string, code: string): Promise<unknown>;
    accessToken(userId: string, server: string): Promise<string | null>;
  };
  sessions: {
    create(userId: string): Promise<string>;
    isBusy(sessionId: string): boolean;
    missingAuth(userId: string): Promise<string[]>;
    stream(userId: string, sessionId: string, text: string, signal: AbortSignal): Response;
  };
  store: Pick<Store, "sessionOwner">;
}) {
  const app = new Koa();
  const router = new Router();
  const auth = requireUser(deps.verify);

  router.post("/workspace", auth, async (ctx) => {
    ctx.body = await deps.workspaces.provision(ctx.state.userId);
  });

  router.get("/oauth/:server/start", auth, (ctx) => {
    ctx.body = { authorizationUrl: deps.oauth.start(ctx.state.userId, ctx.params.server) };
  });

  router.get("/oauth/callback", async (ctx) => {
    try {
      await deps.oauth.complete(String(ctx.query.state ?? ""), String(ctx.query.code ?? ""));
      ctx.type = "html";
      ctx.body = "<p>授权完成，可以关闭此页面。</p>";
    } catch (err) {
      ctx.status = 400;
      ctx.body = { error: (err as Error).message };
    }
  });

  router.post("/sessions", auth, async (ctx) => {
    ctx.body = { sessionId: await deps.sessions.create(ctx.state.userId) };
  });

  router.post("/sessions/:id/messages", auth, async (ctx) => {
    const sessionId = ctx.params.id;
    if (deps.store.sessionOwner(sessionId) !== ctx.state.userId) {
      ctx.status = 404;
      ctx.body = { error: "not found" };
      return;
    }
    if (deps.sessions.isBusy(sessionId)) {
      ctx.status = 409;
      ctx.body = { error: "session is busy" };
      return;
    }
    const missing = await deps.sessions.missingAuth(ctx.state.userId);
    if (missing.length > 0) {
      ctx.status = 428;
      ctx.body = { error: "authorization required", servers: missing };
      return;
    }
    const parsed = MessageBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "text is required" };
      return;
    }
    const controller = new AbortController();
    ctx.res.on("close", () => controller.abort());
    const response = deps.sessions.stream(ctx.state.userId, sessionId, parsed.data.text, controller.signal);
    ctx.status = response.status;
    response.headers.forEach((value, key) => ctx.set(key, value));
    ctx.body = Readable.fromWeb(response.body!);
  });

  app.use(bodyParser());
  app.use(router.routes()).use(router.allowedMethods());
  return app;
}
```

Expected: `pnpm vitest run src/app.test.ts` 五条用例通过。

- [ ] **Step 6: 运行测试与类型检查**

```powershell
pnpm vitest run src/app.test.ts
pnpm typecheck
```

Expected: 通过。若 `ctx.state.userId` 类型报错，在 `app.ts` 顶部添加 Koa `DefaultState` 的声明扩展，只改类型，不改逻辑。

---

## Task 9: 服务入口、MCP 登记脚本与全量测试

**Files:**

- Create: `src/server.ts`
- Create: `scripts/register-mcp.ts`
- Create: `src/integration.test.ts`
- Modify: `src/workspace.ts`（无）

**Interfaces:**

- Consumes: 全部前序模块
- Produces: 可运行的 `pnpm dev` 服务；`pnpm register-mcp <json 文件>` 写入 MCP 登记。

**端到端测试（假 OAuth 服务）：** 启动假 MCP、假授权与 token 端点，走完整流程：初始化 Workspace → 获取授权链接 → 模拟回调 → 检查 `mcp.list` 含 `oauth-fake` 且假 MCP 收到 `Bearer` token。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/integration.test.ts`
- `pnpm test`（完整测试套件）

- [ ] **Step 1: 写入 `src/server.ts`**

```ts
// src/server.ts
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { openStore } from "./store.ts";
import { createVerifier } from "./auth.ts";
import { createWorkspaces } from "./workspace.ts";
import { createOAuth } from "./oauth.ts";
import { createHost } from "./host.ts";
import { createSessions } from "./sessions.ts";
import { createApp } from "./app.ts";

const config = loadConfig();
mkdirSync(config.DATA_DIR, { recursive: true });

const store = openStore(join(config.DATA_DIR, "bv-agent.db"));
const host = await createHost({ databasePath: join(config.DATA_DIR, "sessions.db") });
const oauth = createOAuth({
  store,
  key: Buffer.from(config.TOKEN_KEY, "hex"),
  redirectUri: `${config.PUBLIC_BASE_URL}/oauth/callback`,
});
const workspaces = createWorkspaces({
  store,
  rootDir: join(config.DATA_DIR, "users"),
  skillsDir: "skills",
});
const sessions = createSessions({
  host,
  store,
  oauth,
  model: { providerID: config.MODEL_PROVIDER, id: config.MODEL_ID },
  directoryOf: (userId) => store.getWorkspace(userId),
});

const app = createApp({ verify: createVerifier(config.BACKEND_ME_URL), workspaces, oauth, sessions, store });
const server = app.listen(config.PORT, "127.0.0.1", () => {
  console.log(`bv-agent listening on http://127.0.0.1:${config.PORT}`);
});

const shutdown = async () => {
  server.close();
  await host.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
```

Expected: `pnpm typecheck` 通过。服务只监听 `127.0.0.1`。

- [ ] **Step 2: 写入 `scripts/register-mcp.ts`**

```ts
// scripts/register-mcp.ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openStore, type McpServer } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("用法：pnpm register-mcp <servers.json>");
const servers = JSON.parse(await readFile(file, "utf8")) as McpServer[];

const store = openStore(join(process.env.DATA_DIR ?? "./data", "bv-agent.db"));
for (const s of servers) store.addMcpServer(s);
store.close();
console.log(`已登记 ${servers.length} 个 MCP Server`);
```

Expected: 对一个示例 JSON 文件运行 `pnpm register-mcp servers.json` 输出"已登记 N 个 MCP Server"。

- [ ] **Step 3: 写入失败的端到端测试**

```ts
// src/integration.test.ts
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createOAuth } from "./oauth.ts";
import { createWorkspaces } from "./workspace.ts";
import { createHost } from "./host.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

describe("OAuth MCP initialization (fake services)", () => {
  it("authorizes once and makes the MCP visible in the workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-int-"));
    const fake = await startFakeMcp();
    const store = openStore(":memory:");
    store.addMcpServer({
      name: "oauth-fake",
      url: fake.url,
      oauth: { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" },
    });

    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: "t1", expires_in: 3600 }), { status: 200 })) as typeof fetch;
    const oauth = createOAuth({
      store,
      key: randomBytes(32),
      redirectUri: "http://localhost/oauth/callback",
      fetchImpl,
    });
    const workspaces = createWorkspaces({ store, rootDir: join(dir, "users"), skillsDir: join(dir, "skills") });
    await mkdir(join(dir, "skills"), { recursive: true });

    const { directory } = await workspaces.provision("alice");
    const url = new URL(oauth.start("alice", "oauth-fake"));
    await oauth.complete(url.searchParams.get("state")!, "code-1");
    expect(await oauth.accessToken("alice", "oauth-fake")).toBe("t1");

    const host = await createHost();
    try {
      await host.mcp.add({
        server: "oauth-fake",
        location: { directory },
        config: { type: "remote", url: fake.url, headers: { Authorization: `Bearer ${await oauth.accessToken("alice", "oauth-fake")}` } },
      });
      await host.mcp.connect({ server: "oauth-fake", location: { directory } });
      await new Promise((r) => setTimeout(r, 2000));
      expect(fake.seenAuthorization).toContain("Bearer t1");
      const list = JSON.stringify(await host.mcp.list({ location: { directory } }));
      expect(list).toContain("oauth-fake");
    } finally {
      await host.close();
      await fake.close();
      store.close();
    }

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(JSON.stringify(config)).not.toContain("t1");
  }, 60_000);
});
```

- [ ] **Step 4: 运行端到端测试，确认红（若 Task 1–8 已完成则应为绿，否则按失败原因修复）**

```powershell
pnpm vitest run src/integration.test.ts
```

Expected: 若 Task 7 门禁已通过，此用例为绿；若失败，原因应指向 SDK 调用细节，只修复该处。

- [ ] **Step 5: 运行全量测试与类型检查**

```powershell
pnpm typecheck
pnpm test
```

Expected: 所有单元测试与端到端测试通过；类型检查无错误。

- [ ] **Step 6: 启动服务做一次冒烟检查**

```powershell
$env:NODE_USE_SYSTEM_CA = '1'
$env:BACKEND_ME_URL = 'http://backend.local/api/me'
$env:PUBLIC_BASE_URL = 'http://localhost:4400'
$env:TOKEN_KEY = ('a' * 64)
$env:MODEL_PROVIDER = 'dmxapi'
$env:MODEL_ID = 'deepseek-v4.1-flash-1017'
pnpm dev
```

另开一个终端执行：

```powershell
curl.exe -i -X POST http://127.0.0.1:4400/workspace
```

Expected: 服务启动并输出 `listening on http://127.0.0.1:4400`；无 cookie 的请求返回 `401`。

---

## Self-review 结果

- 第一轮与第二轮的 14 项决定都映射到任务：Q1→全部；Q2→Task 5、8；Q3→Task 6、8；Q4→Task 6；Q5→Task 4；Q6→Task 2；Q7→Task 1、9；Q8→Task 1；Q9→Task 5；Q10→Task 7、5；Q11→Task 2、8；Q12→已保存（CONTEXT.md、ADR 0001、0002）；Q13→Task 8；Q14→Task 9（假 OAuth MCP）。
- 每个任务都列出文件、接口与检查命令。
- 完整测试套件在 Task 9 执行。
- 未留 TBD；标注为"需人工确认"的只有 G2 与 Task 7 Step 5 中的键名，理由是 SDK 的内置工具禁用键未核对，门禁会卡住这一点。

---

## 未决与风险

1. A2：后端当前用户接口未确认，Task 4 的 `{ id }` 形状是假设。
2. A3：需要 OAuth 的 MCP 清单尚未提供。Task 6 与 Task 9 只用假服务验证。
3. G2：禁用内置工具的配置键未核对，只能通过门禁验证。
4. G5：`database.path` 选项名未核对。
5. 授权是一次浏览器同意，不可能完全无人参与（Q3 默认方案）。
6. 全局 OpenCode 配置隔离依赖门禁 G0 的结果；若泄漏，需要先解决。

---

## 修订 1：全局配置隔离与 G0 断言（待批准）

**触发原因：** G0 门禁实际失败。全局 MCP（`jenkins`、`gitlab`、`playwright`、`codegraph`、`figma`）在会话 prompt 时被加载。原断言只检查 `mcp.list` 输出，漏检了这一点。

**证据（`.scratch/isolation-spike.ts`）：**

- 不隔离：prompt 时 SDK 日志中出现全局 MCP（`jenkins` 4 次、`gitlab` 4 次、`figma` 2 次）。
- 隔离 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`APPDATA`、`LOCALAPPDATA`，但不提供 provider 配置：prompt 执行失败（`session.execution.failed`）。隔离会丢失模型 provider。
- 隔离，并在隔离目录的 `.config/opencode/opencode.jsonc` 中只写入 `providers`：prompt 成功，且全局 MCP 不再出现（`HAS_JENKINS=false`）。
- 完整门禁在隔离环境下运行（`.scratch/gates-isolated.log`）：G0（旧断言）、G1、G3、G4、G5 通过。G2 待人工检查。

**变更：**

1. Task 7 的 `src/host.ts` 改为 `createHost({ databasePath, isolatedHome, onLog })`。
   - `isolatedHome` 为目录。设置 `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`APPDATA`、`LOCALAPPDATA` 指向它，并写入 `.config/opencode/opencode.jsonc`，内容只包含 `providers`。
   - `providers` 来自网关自己的配置，不读取用户全局配置。密钥仍使用 `{env:...}`。
   - `onLog` 接收 SDK 日志条目，供 G0 新断言使用。
2. `scripts/spike-gates.ts` 的 G0 改为：会话 prompt 期间，`onLog` 捕获的所有日志文本不包含 `gitlab`、`jenkins`、`playwright`、`codegraph`、`figma`，且 `mcp.list` 也不包含这些名字。
3. Task 9 的 `src/server.ts` 在创建 host 之前，把隔离目录设为 `DATA_DIR/host-home`。
4. 隔离通过修改进程级 `process.env` 实现，会影响整个网关进程的 `homedir()`。因此只在服务入口和门禁脚本中设置，单元测试不设置。
5. 限制：用户全局 `auth.json` 中的 provider 凭据（例如 github-copilot）在隔离后不可用。第一版只需要 dmxapi，凭据通过 `DMXAPI_API_KEY` 注入。新增 provider 需要在网关配置中显式登记。

**新增 Expected：** G0 新版通过；G1、G3、G4、G5 在隔离环境下重跑通过。

**不变：** Task 8、G2 人工检查、ADR 0001、ADR 0002。

**需要你批准：** 是否采用本修订，并继续 Task 7 至 Task 9。

---

## 修订 2：会话输出改为原样 SSE，移除 `ai` 依赖（已批准，方案 A）

**触发原因：** 前端不再使用 `useChat`，改为直接消费 OpenCode 原生事件。用户明确要求不做 DTO 转换。

**变更（覆盖 Q13 与 Task 8 中的对应部分）：**

1. 输出协议：不再使用 UI Message Stream v1。每个事件写成 `data: <JSON>\n\n`，payload 原样输出，不做字段转换。
2. 响应头：`content-type: text/event-stream`、`cache-control: no-cache`、`connection: keep-alive`。不再设置 `x-vercel-ai-ui-message-stream`。
3. 归属过滤（路由过滤，不是 DTO）：`sessionOf(event) = event.data?.sessionID ?? event.data?.form?.sessionID`。只转发 `sessionOf(event) === sessionId` 的事件。
4. 终止事件：`session.execution.succeeded`、`session.execution.failed`、`session.execution.interrupted`。收到后结束流。
5. 心跳：每 15 秒输出注释行 `: ping\n\n`。
6. 客户端断开：取消订阅；若运行尚未结束，调用 `host.session.interrupt({ sessionID })` 停止 OpenCode 中的运行。该接口在运行时存在，但不在公开类型中，签名需先核实。
7. 原样转发范围：本会话的全部事件，不做类型白名单（方案 A）。风险已告知：instructions、inbox、shell 输出、reasoning 等会发送到浏览器。
8. `prompt` 抛错（例如 OpenCode 侧已忙或模型配置错误）时，不合成事件。记录日志后结束流，客户端通过连接关闭感知。
9. 依赖：删除 `ai`。

**不变：** 路由路径、状态码（401、404、409、428、400）、`requireUser`、OAuth 与 Workspace 相关内容、门禁 G0–G5。

**新增测试：** `src/sse.test.ts`（格式与心跳）、`src/sessions.test.ts`（归属过滤、终止事件、断开时 interrupt）。`src/app.test.ts` 的流式桩改为返回 `{ headers, body }`。

---

## 修订 3：表单回复与取消路由（已批准）

**触发原因：** 启用 `question` 后，`form.created` 已能通过 SSE 送达，但没有接口可以回复或取消表单，模型会一直阻塞。

**新增路由：**

- `POST /sessions/:id/forms/:formId/reply`，请求体 `{ answer: { [key]: value } }`。成功返回 204。
- `POST /sessions/:id/forms/:formId/cancel`，请求体可选 `{ message?: string }`。成功返回 204。

**实现要点：**

1. 待答表单登记：流处理中遇到 `form.created` 时，记录 `formId → { sessionId, userId, fields }`；遇到 `form.replied` / `form.cancelled` 时删除（以 `event.data.id` 为表单 ID）。流结束时删除该会话的全部待答表单。
2. 归属校验：只有记录中的 `userId` 与 `sessionId` 都匹配时才允许操作，否则返回 404。不信任客户端传入的会话或表单。
3. 答案校验（zod）：按记录的 `fields` 动态生成 schema。
   - 每个字段必须存在，未知 key 拒绝。
   - `string`：若 `custom=false` 则必须是某个 option 的 value，否则任意字符串。
   - `number`、`integer`、`boolean`：类型校验，`integer` 必须为整数。
   - `multiselect`：数组，元素规则同 `string`。
   - `external` 等其他类型：拒绝。
   - 校验失败返回 400。
4. 调用 SDK：`host.session.form.reply({ sessionID, formID, answer })` 与 `host.session.form.cancel({ sessionID, formID, message })`。该接口不在公开类型中，通过类型包装访问。SDK 报错（例如表单已被处理）转为 409。
5. 错误映射：归属或表单不存在 → 404；答案不合法 → 400；SDK 报错 → 409。

**新增文件：** `src/forms.ts`（答案校验、SDK 类型包装、`FormError`）。

**新增测试：** `src/forms.test.ts`（校验规则）、`src/sessions.test.ts` 增加表单登记、回复、取消、越权、流结束后失效的用例、`src/app.test.ts` 增加路由映射用例、`test/sse-http.e2e.test.ts` 增加回复后流继续输出的用例（E2E 模式）。
