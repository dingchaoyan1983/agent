# 06: 工具可见性门禁与 token 不落盘回归测试

**Goal:** 用两个自动化 E2E 测试把两条安全边界固定下来：① 生产配置下模型可见工具恰好等于 `["question", "skill"]`（用本地假模型服务截获发给模型的请求，不再依赖模型自述）；② 注入 MCP 的 Bearer token 不会被 OpenCode 写入磁盘、事件流或 `mcp.list` 返回值。

**Architecture:** 只增加测试与测试支持代码，不改 `src/` 的生产代码。`test/fixtures/fake-model.ts` 是一个 OpenAI 兼容的假服务，记录每个 `/v1/chat/completions` 请求里的 `tools` 名单并回复最小的流式 completion。`test/tool-visibility.e2e.test.ts` 用真实的 `createWorkspaces().provision`、真实的 `providers` 表（仅把 `baseURL` 换成假服务）和窄 `Host` 发起一次 Run，断言模型收到的工具集合。`test/token-persistence.e2e.test.ts` 走完 `add` + `connect` + `list`，扫描隔离 root 下的所有文件，并带阳性对照。删除 `scripts/spike-gates.ts` 里靠模型自述的 G2。

**Tech Stack:** TypeScript、Vitest（`E2E=1` 开关）、`@opencode/sdk` 2.4.1。

**Spec:** 对话中 grilling 的 6 项决定（Q1–Q6）；实测依据 `.scratch/tools-visible-spike.ts`、`.scratch/token-persistence-spike.ts`。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 实测事实（SDK 2.4.1）：
  - 生产配置下模型收到的 `tools` 恰为 `["question", "skill"]`；无禁用配置时收到 14 个：`edit`、`generate_image`、`generate_video`、`glob`、`grep`、`question`、`read`、`shell`、`skill`、`subagent`、`webfetch`、`websearch`、`write`、`execute`。
  - 请求发往 `POST /v1/chat/completions`，`stream: true`，工具名在 `body.tools[].function.name`。
  - token 在隔离 root（`sessions.db`、两个 `opencode.jsonc`）、`mcp.list` 返回值、事件流、warn 级日志里都未出现；`mcp.add` 的条目只存在于内存，重启宿主后消失。
- 断言是"恰好等于"允许清单，不是"不含禁用名"：新增或消失的工具都要让测试失败；将来启用或禁用 `question` 时必须同步更新允许清单。允许清单写在测试文件里。
- 只跑生产配置这一次探针，不跑基线探针。只用零个 MCP Server 的 Workspace；门禁**不覆盖** MCP 提供的工具（已知缺口）。
- 假模型服务**不需要**真实模型和 API key；两个测试都只在 `E2E=1` 下运行，默认的 `pnpm test` 不受影响。
- token 测试只扫描隔离 root，不扫描真实用户目录（那是机器相关的）；必须带阳性对照，对照失败视为测试无效。
- 不改 `src/` 下的任何文件、`package.json`、`pnpm-lock.yaml`、`tsconfig.json`。
- 已知缺口（不在本计划内）：① 门禁只验证 `question`/`skill` 的**可见性**，不验证被调用时的行为，也不覆盖 MCP 工具；② 两个测试都要启动真实 SDK，每个约 40 秒，受冷启动偶发超时影响（已出现 3 次，原因未查明）；③ 假服务依赖"OpenCode 用流式 OpenAI 格式发请求"这一当前行为，SDK 升级后若改变，应更新假服务，而不是放宽断言；④ 只验证了明文形式（UTF-8、UTF-16、base64）的 token，没有证明"没有任何形式的持久化"。

**Precondition:** 基线为提交 `93f4ee4`，工作区干净；本计划文件和两个 spike（`.scratch/token-persistence-spike.ts`、`.scratch/tools-visible-spike.ts`）是未提交的，属于本批。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/tool-visibility.e2e.test.ts test/token-persistence.e2e.test.ts test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts`

---

## Task 1: 假模型服务与工具可见性门禁

**Files:**

- Create: `test/fixtures/fake-model.ts`
- Create: `test/tool-visibility.e2e.test.ts`

**Interfaces:**

- Consumes: `createHost` from `src/host.ts`；`providers` from `src/providers.ts`；`openStore` from `src/store.ts`；`createWorkspaces` from `src/workspace.ts`；`model` from `test/helpers/e2e-app.ts`
- Produces:
  ```ts
  export async function startFakeModel(): Promise<{
    baseURL: string; // 形如 http://127.0.0.1:<port>/v1
    requests: { url: string; tools: string[]; stream: boolean }[];
    close(): Promise<void>;
  }>;
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run test/tool-visibility.e2e.test.ts`（默认应被跳过）
- 带 `E2E=1` 运行同一文件

- [ ] **Step 1: 写假模型服务**

新建 `test/fixtures/fake-model.ts`：

```ts
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeModelRequest = { url: string; tools: string[]; stream: boolean };

export async function startFakeModel() {
  const requests: FakeModelRequest[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({
      url: req.url ?? "",
      tools: (body.tools ?? []).map((t: any) => t.function?.name ?? t.name ?? "?"),
      stream: Boolean(body.stream),
    });
    const base = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 1, model: body.model ?? "fake" };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
      res.end("data: [DONE]\n\n");
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage,
        }),
      );
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
```

Expected: 文件通过类型检查。

- [ ] **Step 2: 写门禁测试**

新建 `test/tool-visibility.e2e.test.ts`：

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost, type Host } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { openStore, type Store } from "../src/store.ts";
import { createWorkspaces } from "../src/workspace.ts";
import { model } from "./helpers/e2e-app.ts";
import { startFakeModel } from "./fixtures/fake-model.ts";

// The tools the model may see in a provisioned Workspace with no MCP servers. Update this list deliberately when
// enabling or disabling a tool in src/workspace.ts; a tool OpenCode adds on its own must make this test fail.
const ALLOWED_TOOLS = ["question", "skill"];

const TERMINAL = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"];

describe.skipIf(process.env.E2E !== "1")("tools visible to the model", () => {
  let fakeModel: Awaited<ReturnType<typeof startFakeModel>>;
  let host: Host;
  let store: Store;
  let workspaces: ReturnType<typeof createWorkspaces>;

  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "bv-visible-"));
    const skillsDir = join(root, "skills");
    await mkdir(join(skillsDir, "probe-skill"), { recursive: true });
    await writeFile(join(skillsDir, "probe-skill", "SKILL.md"), "---\nname: probe-skill\ndescription: probe\n---\nprobe\n");

    fakeModel = await startFakeModel();
    const fakeProviders = {
      ...providers,
      dmxapi: { ...providers.dmxapi, settings: { baseURL: fakeModel.baseURL, apiKey: "fake-key" } },
    };
    host = await createHost({ isolatedHome: join(root, "home"), providers: fakeProviders });
    store = openStore(":memory:");
    workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
  }, 60_000);

  afterAll(async () => {
    await host?.close();
    await fakeModel?.close();
    store?.close();
  });

  it("exposes exactly the allowed tools to the model in a provisioned Workspace", async () => {
    const { directory } = await workspaces.provision("gate");
    const session = await host.sessions.create({ directory, title: "gate", model });

    const controller = new AbortController();
    const finished = (async () => {
      for await (const event of host.events(controller.signal)) {
        if (event.data?.sessionID === session.id && TERMINAL.includes(event.type)) return event.type;
      }
      return "ENDED";
    })();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("TIMEOUT"), 90_000);
    });
    await host.sessions.prompt({ sessionId: session.id, text: "hi" });
    const outcome = await Promise.race([finished, timeout]);
    clearTimeout(timer);
    controller.abort();

    expect(outcome).toBe("session.execution.succeeded");
    const withTools = fakeModel.requests.filter((r) => r.tools.length > 0);
    expect(withTools.length).toBeGreaterThan(0);
    for (const request of withTools) {
      expect([...request.tools].sort()).toEqual([...ALLOWED_TOOLS].sort());
    }
  }, 120_000);
});
```

Expected: 文件通过类型检查。

- [ ] **Step 3: 类型检查并确认默认被跳过**

```bash
pnpm typecheck
pnpm vitest run test/tool-visibility.e2e.test.ts
```

Expected: 类型检查干净；测试文件显示 1 个被跳过（没有设置 `E2E`）。

- [ ] **Step 4: 带 `E2E=1` 运行（应通过）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/tool-visibility.e2e.test.ts
```

Expected: 1 个用例通过（约 40–60 秒）。若失败，先看失败信息里 `request.tools` 的实际内容：如果与 spike 的实测（`["question","skill"]`）不符，停下来报告，不要改允许清单或断言迁就。

- [ ] **Step 5: 变异检查：证明门禁真的会咬人**

用编辑工具把 `src/workspace.ts` 的 `DISABLED_TOOLS` 里 `  "shell",` 这一行临时删掉，再运行：

```powershell
pnpm vitest run test/tool-visibility.e2e.test.ts
```

Expected: 测试**失败**，差异里能看到多出了 `shell`。随后立刻恢复：

```bash
git checkout -- src/workspace.ts
git diff --stat -- src
```

Expected: `git diff --stat -- src` 无输出（`src/` 没有任何残留改动）。再次运行测试，确认恢复后重新通过。

---

## Task 2: token 不落盘回归测试

**Files:**

- Create: `test/token-persistence.e2e.test.ts`

**Interfaces:**

- Consumes: `createSdk`、`adaptSdk` from `src/host.ts`；`buildWorkspaceConfig` from `src/workspace.ts`；`startFakeMcp` from `test/fixtures/fake-mcp.ts`
- Produces: 无

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run test/token-persistence.e2e.test.ts`（默认应被跳过）
- 带 `E2E=1` 运行同一文件

- [ ] **Step 1: 写回归测试**

新建 `test/token-persistence.e2e.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { adaptSdk, createSdk } from "../src/host.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { startFakeMcp } from "./fixtures/fake-mcp.ts";

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

const encodings = (text: string) => [
  Buffer.from(text, "utf8"),
  Buffer.from(text, "utf16le"),
  Buffer.from(Buffer.from(text).toString("base64")),
];

const filesContaining = async (root: string, text: string) => {
  const needles = encodings(text);
  const hits: string[] = [];
  for await (const path of walk(root)) {
    const content = await readFile(path);
    if (needles.some((needle) => content.includes(needle))) hits.push(path.replace(root, "<root>"));
  }
  return hits;
};

describe.skipIf(process.env.E2E !== "1")("MCP Bearer token persistence", () => {
  it("keeps the token out of the data directory, the list response and the event stream", async () => {
    const token = "SENTINEL-" + randomBytes(12).toString("hex");
    const control = "CONTROL-" + randomBytes(8).toString("hex");
    const root = await mkdtemp(join(tmpdir(), "bv-token-"));
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, ".agents", "skills"), { recursive: true });
    await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
    const fake = await startFakeMcp();

    const sdk = await createSdk({
      databasePath: join(root, "sessions.db"),
      isolatedHome: join(root, "home"),
      providers: {},
    });
    const host = adaptSdk(sdk);
    const events: string[] = [];
    const pump = (async () => {
      for await (const event of sdk.events.subscribe()) events.push(JSON.stringify(event));
    })().catch(() => {});

    let listResponse = "";
    let duringRun: string[] = [];
    try {
      // A session title the SDK is known to persist: proves the scan below can see plaintext in the data directory.
      await host.sessions.create({ directory: workspace, title: control, model: { providerID: "x", id: "y" } });
      const outcome = await host.mcp.connect({ directory: workspace, server: "oauth-fake", url: fake.url, token });
      expect(outcome).toBe("connected");
      listResponse = JSON.stringify(await sdk.mcp.list({ location: { directory: workspace } }));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      duringRun = await filesContaining(root, token);
    } finally {
      await sdk.close();
    }
    await pump;
    await fake.close();

    expect(fake.seenAuthorization.some((header) => header.includes(token))).toBe(true);
    expect(listResponse).not.toContain(token);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.includes(token))).toBe(false);
    expect(duringRun).toEqual([]);
    expect(await filesContaining(root, token)).toEqual([]);
    expect((await filesContaining(root, control)).length).toBeGreaterThan(0);
  }, 120_000);
});
```

Expected: 文件通过类型检查。

- [ ] **Step 2: 类型检查并确认默认被跳过**

```bash
pnpm typecheck
pnpm vitest run test/token-persistence.e2e.test.ts
```

Expected: 类型检查干净；测试文件显示 1 个被跳过。

- [ ] **Step 3: 带 `E2E=1` 运行（应通过）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'
pnpm vitest run test/token-persistence.e2e.test.ts
```

Expected: 1 个用例通过。若阳性对照 `expect((await filesContaining(root, control)).length).toBeGreaterThan(0)` 失败，说明扫描无效或 SDK 不再把 Session 标题写入数据目录，停下来报告，不要去掉这条对照。

- [ ] **Step 4: 变异检查：证明测试真的会咬人**

在测试里 `duringRun = await filesContaining(root, token);` 的**上一行**临时加入一行，模拟"token 被持久化"：

```ts
      await writeFile(join(root, "leak.txt"), token);
```

运行：

```powershell
pnpm vitest run test/token-persistence.e2e.test.ts
```

Expected: 测试**失败**，在 `duringRun` 或最后一条 `filesContaining(root, token)` 的断言里能看到 `<root>\leak.txt`。随后删除这一行，再运行一次，确认恢复通过。

```bash
git diff --stat -- test/token-persistence.e2e.test.ts
```

Expected: 文件仍是未跟踪状态（没有 diff 输出），内容与 Step 1 一致。

---

## Task 3: 删除靠自述的 G2，完整验证

**Files:**

- Modify: `scripts/spike-gates.ts`（删除 G2，去掉不再使用的导入）

**Interfaces:**

- Consumes: Task 1 的门禁测试取代 G2
- Produces: 无

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E 命令见顶部 Checks

- [ ] **Step 1: 删除 G2**

`scripts/spike-gates.ts`：

1. 导入行 `import { buildWorkspaceConfig, DISABLED_TOOLS } from "../src/workspace.ts";` 改为 `import { buildWorkspaceConfig } from "../src/workspace.ts";`。
2. 删除这一段（原第 80–83 行）：

```ts
  const toolReply = await ask(session.id, "请列出你当前可以调用的所有工具名称，每行一个，不要做任何其他操作。");
  console.log("G2 模型回复（人工复核用）：\n" + toolReply);
  const mentioned = DISABLED_TOOLS.filter((t) => new RegExp(`(^|[^a-z_])${t}($|[^a-z_])`, "i").test(toolReply));
  assert(mentioned.length === 0, `G2 内置与高权限工具已禁用（回复中出现：${mentioned.join(",") || "无"}）`);
```

并在原位置换成一行说明：

```ts
  // G2 (tools visible to the model) is checked deterministically by test/tool-visibility.e2e.test.ts.
```

- [ ] **Step 2: 类型检查与脚本运行**

```bash
pnpm typecheck
```

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm gates
```

Expected: 类型检查干净；`pnpm gates` 输出 G0（10 条）、G1、G3、G4、G5 全部"通过"，不再出现 G2。

- [ ] **Step 3: 确认没有改动生产代码**

```bash
git status --short
git diff --stat -- src package.json pnpm-lock.yaml tsconfig.json
```

Expected: 变更只有 `scripts/spike-gates.ts`、新增的两个测试与一个 fixture、两个 spike 和本计划文件；第二条命令无输出。

- [ ] **Step 4: 全量验证**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查干净；单元测试全部通过（数量与此前一致：95 个，新增的两个 E2E 默认跳过，所以跳过数由 5 变为 7）。

- [ ] **Step 5: 全部 E2E（真实 OpenCode）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/tool-visibility.e2e.test.ts test/token-persistence.e2e.test.ts test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts
```

Expected: 4 个文件、7 个用例全部通过（`tool-visibility` 1 个、`token-persistence` 1 个、`form-flow` 4 个、`sse-http` 1 个）。若出现冷启动偶发超时，记录后重跑，不要改断言迁就。

浏览器验证：跳过，本次不涉及前端。
