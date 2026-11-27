# 05: 收窄 Host seam

**Goal:** 让 OpenCode SDK 只出现在 `src/host.ts` 一个文件里：网关通过自己定义的窄 `Host` interface 使用 Agent 引擎，真实 SDK 与内存假实现是它的两个 adapter；同时修复 `tsc` 下 SDK 类型整体退化成 `any` 的问题。

**Architecture:** `src/host.ts` 导出窄 `Host`（`events(signal)`、`sessions.create/prompt/interrupt`、`forms.reply/cancel`、`mcp.connect`、`close`）、纯函数 `adaptSdk(sdk)`（真实 SDK adapter）、`createSdk(options)`（环境隔离 + 创建原始 SDK，仅限脚本与测试）和 `createHost(options)`（`adaptSdk(await createSdk(...))`）。SDK 的字段改名、状态词汇、`session.form` 的未公开接口强转都收进 `adaptSdk`。`sessions.ts`、`forms.ts`、`mcp.ts` 只依赖窄 `Host` 的相应切片。`test/helpers/fake-host.ts` 是内存 adapter，替换三份手写假 host。

**Tech Stack:** TypeScript（`tsc --noEmit`）、Vitest、`@opencode/sdk` 2.4.1。

**Spec:** 对话中 grilling 两轮共 9 项决定；评审报告候选 5；本会话的探针结论（见 Global Constraints）。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 术语用 `CONTEXT.md`：Host、Run、Form、Workspace、接入（Host 已写入）。
- 实测事实：SDK 的 `.d.ts` 使用无扩展名的相对导入，在 `moduleResolution: NodeNext` 下无法解析，错误被 `skipLibCheck` 吞掉，`Host`（即 `Awaited<ReturnType<typeof OpenCode.create>>`）整体退化为 `any`。改用 `moduleResolution: bundler` 后，类型生效，整个代码库只多出 `scripts/spike-gates.ts:38` 一处真实错误。
- **行为不变**：HTTP 路径、状态码、文案、SSE 内容、锁、表单与 MCP 接入的策略都不变；对 SDK 发出的调用（方法与参数）也不变，只是集中到 `adaptSdk`。
- 窄 `Host` 的入参用网关自己的字段名（`sessionId`、`formId`、`directory`），不泄露 SDK 的 `sessionID`/`location` 形状。
- 事件类型是网关自己的最小形状 `HostEvent = { type: string; data?: any }`；SSE 仍原样透传。
- SDK 状态词汇只在 `adaptSdk` 里出现：`connected` → `connected`；`needs_auth` → `needs-auth`；`failed`、`pending`、`disabled`、不在列表、`add`/`connect`/`list` 抛出的异常 → `unavailable`（原始错误只写 `console.error`，不进入返回值）。`Host.mcp.connect` 对连接问题**不抛错**。
- `src/` 的生产代码（除 `src/host.ts` 外）不得 import `createSdk`，也不得再出现 `host.mcp.add/list`、`host.events.subscribe`、`host.session.`。
- 不改 `package.json`、`pnpm-lock.yaml`、`oauth.ts`、`workspace.ts`、`store.ts`、`app.ts`、`sse.ts`。
- 已知缺口（不在本计划内）：① 窄 `Host` 与真实 SDK 之间没有契约测试（同一套用例同时跑假实现和真实 SDK），只靠 `adaptSdk` 的桩测试和已有的真实 SDK 集成用例；② `src/integration.test.ts` 里原有用例在冷启动时偶发超时失败（已出现 3 次，原因未查明，与本计划无关）；③ `HostEvent.data` 仍是 `any`。

**Precondition:** 基线为提交 `c1aef97`；`CONTEXT.md`（新增 Host）、本计划文件是未提交的，属于本批。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts`

**任务顺序说明:** 窄 interface 先以过渡名 `HostApi` 引入（Task 2），调用方迁移完成后（Task 3）再做机械改名（Task 4），这样每个任务结束时项目都能通过类型检查和测试。

---

## Task 1: 修复类型检查，让 SDK 类型生效

**Files:**

- Modify: `tsconfig.json`
- Modify: `scripts/spike-gates.ts:37-41`

**Interfaces:**

- Consumes: 无
- Produces: `tsc --noEmit` 对 `@opencode/sdk` 使用真实类型

**Checks:**

- `pnpm typecheck`
- `pnpm test`

- [ ] **Step 1: 确认当前是 `any`（基线）**

新建临时文件 `src/_probe.ts`：

```ts
import type { Host } from "./host.ts";
declare const host: Host;
const a: number = host;
export {};
```

```bash
pnpm typecheck
```

Expected: **没有**关于 `_probe.ts` 的错误（说明 `Host` 是 `any`）。随后删除 `src/_probe.ts`。

- [ ] **Step 2: 改 `tsconfig.json`**

把 `"module": "NodeNext"` 改为 `"module": "ESNext"`，把 `"moduleResolution": "NodeNext"` 改为 `"moduleResolution": "bundler"`。其余不动。

- [ ] **Step 3: 运行类型检查并修复真实错误**

```bash
pnpm typecheck
```

Expected: 恰有 `scripts/spike-gates.ts(38,…)` 的 `TS2339`（对事件联合类型读 `sessionID`）。若还有别的错误（例如 `src/mcp.ts` 里的 `McpStatus` 赋值），只调整类型写法，不改行为。

把 `scripts/spike-gates.ts` 的 `ask` 里这一段

```ts
    for await (const event of host.events.subscribe()) {
      if (event.data?.sessionID !== sessionID) continue;
      if (event.type === "session.text.delta") reply.push(event.data.delta);
```

改为（先把事件当作最小形状读取）：

```ts
    for await (const raw of host.events.subscribe()) {
      const event = raw as unknown as { type: string; data?: { sessionID?: string; delta?: string } };
      if (event.data?.sessionID !== sessionID) continue;
      if (event.type === "session.text.delta") reply.push(event.data.delta!);
```

- [ ] **Step 4: 复核探针现在能看到真实类型**

再次放入 Step 1 的 `src/_probe.ts`，运行 `pnpm typecheck`。

Expected: 现在出现 `_probe.ts` 的 `TS2322`（`Host` 不能赋值给 `number`，说明类型已生效）。随后删除 `src/_probe.ts`。

- [ ] **Step 5: 运行测试与类型检查**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查干净；单元测试全部通过。

---

## Task 2: 引入窄 `HostApi`、`adaptSdk` 与内存假 host

**Files:**

- Modify: `src/host.ts`（新增类型与 `adaptSdk`，原有内容不动）
- Create: `src/host.test.ts`
- Create: `test/helpers/fake-host.ts`

**Interfaces:**

- Consumes: 原有 `Host`（SDK 类型别名，Task 4 改名 `Sdk`）
- Produces:
  ```ts
  export type HostEvent = { type: string; data?: any };
  export type McpOutcome = "connected" | "needs-auth" | "unavailable";
  export type HostApi = {
    events(signal: AbortSignal): AsyncIterable<HostEvent>;
    sessions: {
      create(input: { directory: string; title: string; model: { providerID: string; id: string } }): Promise<{ id: string }>;
      prompt(input: { sessionId: string; text: string }): Promise<void>;
      interrupt(sessionId: string): Promise<void>;
    };
    forms: {
      reply(input: { sessionId: string; formId: string; answer: Record<string, unknown> }): Promise<void>;
      cancel(input: { sessionId: string; formId: string; message?: string }): Promise<void>;
    };
    mcp: { connect(input: { directory: string; server: string; url: string; token: string }): Promise<McpOutcome> };
    close(): Promise<void>;
  };
  export function adaptSdk(sdk: Host): HostApi;
  ```
  `test/helpers/fake-host.ts`：`createFakeHost(options?: FakeHostOptions)` 返回 `{ host: HostApi; log; emit(...events); end() }`，以及类型 `FakeHost`、`FakeHostOptions`。

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/host.test.ts`

- [ ] **Step 1: 写失败的 adapter 测试**

新建 `src/host.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { adaptSdk } from "./host.ts";

type Status = { status: string; error?: string } | null;

const stub = (o: { events?: unknown[]; status?: Status; throwOn?: "add" | "connect" | "list" } = {}) => {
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
    close: 0,
  };
  const status: Status = o.status === undefined ? { status: "connected" } : o.status;
  const sdk = {
    events: {
      subscribe: (input: any) => {
        calls.subscribe.push(input);
        return (async function* () {
          yield* o.events ?? [];
        })();
      },
    },
    sessions: {
      create: async (input: any) => {
        calls.create.push(input);
        return { id: "ses_1", title: "ignored" };
      },
      prompt: async (input: any) => {
        calls.prompt.push(input);
      },
    },
    session: {
      interrupt: async (input: any) => {
        calls.interrupt.push(input);
      },
      form: {
        reply: async (input: any) => {
          calls.reply.push(input);
        },
        cancel: async (input: any) => {
          calls.cancel.push(input);
        },
      },
    },
    mcp: {
      add: async (input: any) => {
        if (o.throwOn === "add") throw new Error("add boom");
        calls.add.push(input);
      },
      connect: async (input: any) => {
        if (o.throwOn === "connect") throw new Error("connect boom");
        calls.connect.push(input);
      },
      list: async (input: any) => {
        if (o.throwOn === "list") throw new Error("list boom");
        calls.list.push(input);
        return { data: status ? [{ name: "s", status }] : [] };
      },
    },
    close: async () => {
      calls.close += 1;
    },
  };
  return { calls, host: adaptSdk(sdk as any) };
};

const connectInput = { directory: "/ws/alice", server: "s", url: "http://s.local/mcp", token: "tok" };
const location = { directory: "/ws/alice" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("adaptSdk", () => {
  it("passes the abort signal to the SDK and yields its events untouched", async () => {
    const events = [{ type: "a", data: { x: 1 } }, { type: "b" }];
    const { calls, host } = stub({ events });
    const controller = new AbortController();
    const seen: unknown[] = [];
    for await (const event of host.events(controller.signal)) seen.push(event);
    expect(seen).toEqual(events);
    expect(calls.subscribe).toEqual([{ signal: controller.signal }]);
  });

  it("creates a session in the directory and returns only its id", async () => {
    const { calls, host } = stub();
    const created = await host.sessions.create({ directory: "/ws/alice", title: "chat", model: { providerID: "p", id: "m" } });
    expect(created).toEqual({ id: "ses_1" });
    expect(calls.create).toEqual([{ location, title: "chat", model: { providerID: "p", id: "m" } }]);
  });

  it("maps sessionId to the SDK's sessionID for prompt and interrupt", async () => {
    const { calls, host } = stub();
    await host.sessions.prompt({ sessionId: "ses_1", text: "hi" });
    await host.sessions.interrupt("ses_1");
    expect(calls.prompt).toEqual([{ sessionID: "ses_1", text: "hi" }]);
    expect(calls.interrupt).toEqual([{ sessionID: "ses_1" }]);
  });

  it("forwards Form replies and cancels to the SDK's session.form with SDK field names", async () => {
    const { calls, host } = stub();
    await host.forms.reply({ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } });
    await host.forms.cancel({ sessionId: "ses_1", formId: "frm_1", message: "不需要了" });
    expect(calls.reply).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
    expect(calls.cancel).toEqual([{ sessionID: "ses_1", formID: "frm_1", message: "不需要了" }]);
  });

  it("forwards a Form cancel without a message unchanged", async () => {
    const { calls, host } = stub();
    await host.forms.cancel({ sessionId: "ses_1", formId: "frm_1" });
    expect(calls.cancel).toStrictEqual([{ sessionID: "ses_1", formID: "frm_1", message: undefined }]);
  });

  it("adds, connects and checks an MCP server, sending the token as a Bearer header", async () => {
    const { calls, host } = stub();
    expect(await host.mcp.connect(connectInput)).toBe("connected");
    expect(calls.add).toEqual([
      { server: "s", location, config: { type: "remote", url: "http://s.local/mcp", headers: { Authorization: "Bearer tok" } } },
    ]);
    expect(calls.connect).toEqual([{ server: "s", location }]);
    expect(calls.list).toEqual([{ location }]);
  });

  it("maps a server that rejects the token to needs-auth", async () => {
    const { host } = stub({ status: { status: "needs_auth", error: "Unauthorized" } });
    expect(await host.mcp.connect(connectInput)).toBe("needs-auth");
  });

  it.each([
    ["failed", { status: "failed", error: "fetch failed: internal-secret-host" }],
    ["pending", { status: "pending" }],
    ["disabled", { status: "disabled" }],
    ["absent from the list", null],
  ] as [string, Status][])("maps a server that is %s to unavailable", async (_label, status) => {
    const { host } = stub({ status });
    expect(await host.mcp.connect(connectInput)).toBe("unavailable");
  });

  it.each(["add", "connect", "list"] as const)("maps an SDK exception from %s to unavailable instead of throwing", async (throwOn) => {
    const { host } = stub({ throwOn });
    expect(await host.mcp.connect(connectInput)).toBe("unavailable");
  });

  it("delegates close to the SDK", async () => {
    const { calls, host } = stub();
    await host.close();
    expect(calls.close).toBe(1);
  });
});
```

Expected: 文件因 `adaptSdk` 未导出而失败。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/host.test.ts
```

Expected: 红灯，原因是 `adaptSdk is not a function`（或 import 失败）。

- [ ] **Step 3: 实现窄类型与 `adaptSdk`**

在 `src/host.ts` 末尾追加（原有 `Host`、`createHost`、`isolate` 不动）：

```ts

export type HostEvent = { type: string; data?: any };
export type McpOutcome = "connected" | "needs-auth" | "unavailable";

export type HostApi = {
  events(signal: AbortSignal): AsyncIterable<HostEvent>;
  sessions: {
    create(input: { directory: string; title: string; model: { providerID: string; id: string } }): Promise<{ id: string }>;
    prompt(input: { sessionId: string; text: string }): Promise<void>;
    interrupt(sessionId: string): Promise<void>;
  };
  forms: {
    reply(input: { sessionId: string; formId: string; answer: Record<string, unknown> }): Promise<void>;
    cancel(input: { sessionId: string; formId: string; message?: string }): Promise<void>;
  };
  mcp: { connect(input: { directory: string; server: string; url: string; token: string }): Promise<McpOutcome> };
  close(): Promise<void>;
};

// `session.form` is not in the SDK's public types (2.4.1); re-check this cast and the E2E suite on every SDK upgrade.
type SdkFormApi = {
  reply(input: { sessionID: string; formID: string; answer: Record<string, unknown> }): Promise<unknown>;
  cancel(input: { sessionID: string; formID: string; message?: string }): Promise<unknown>;
};

export function adaptSdk(sdk: Host): HostApi {
  const form = () => (sdk as unknown as { session: { form: SdkFormApi } }).session.form;
  return {
    events: (signal) => sdk.events.subscribe({ signal }) as AsyncIterable<HostEvent>,

    sessions: {
      async create({ directory, title, model }) {
        const session = await sdk.sessions.create({ location: { directory }, title, model });
        return { id: session.id };
      },
      async prompt({ sessionId, text }) {
        await sdk.sessions.prompt({ sessionID: sessionId, text });
      },
      async interrupt(sessionId) {
        await sdk.session.interrupt({ sessionID: sessionId });
      },
    },

    forms: {
      async reply({ sessionId, formId, answer }) {
        await form().reply({ sessionID: sessionId, formID: formId, answer });
      },
      async cancel({ sessionId, formId, message }) {
        await form().cancel({ sessionID: sessionId, formID: formId, message });
      },
    },

    mcp: {
      async connect({ directory, server, url, token }) {
        const location = { directory };
        try {
          await sdk.mcp.add({
            server,
            location,
            config: { type: "remote", url, headers: { Authorization: `Bearer ${token}` } },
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
    },

    close: async () => {
      await sdk.close();
    },
  };
}
```

Expected: 新增 adapter 用例转绿。若类型检查对 `sdk.*` 的某个调用报错（例如品牌化的 ID 类型），只调整类型写法（必要时加窄的 `as`），不改发给 SDK 的方法和参数。

- [ ] **Step 4: 新增内存假 host**

新建 `test/helpers/fake-host.ts`：

```ts
import type { HostApi, HostEvent, McpOutcome } from "../../src/host.ts";

export type FakeHostOptions = {
  mcp?: Record<string, McpOutcome>;
  failForms?: boolean;
};

export function createFakeHost(options: FakeHostOptions = {}) {
  const log = {
    created: [] as unknown[],
    prompts: [] as unknown[],
    interrupts: [] as string[],
    replies: [] as unknown[],
    cancels: [] as unknown[],
    connects: [] as unknown[],
  };
  const queue: HostEvent[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    wake?.();
    wake = null;
  };

  async function* events(signal: AbortSignal): AsyncGenerator<HostEvent> {
    signal.addEventListener("abort", poke);
    try {
      for (;;) {
        if (signal.aborted) return;
        const next = queue.shift();
        if (next) {
          yield next;
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      signal.removeEventListener("abort", poke);
    }
  }

  const failForms = () => {
    if (options.failForms) throw new Error("form already answered");
  };

  const host: HostApi = {
    events,
    sessions: {
      create: async (input) => {
        log.created.push(input);
        return { id: "ses_1" };
      },
      prompt: async (input) => void log.prompts.push(input),
      interrupt: async (sessionId) => void log.interrupts.push(sessionId),
    },
    forms: {
      reply: async (input) => {
        failForms();
        log.replies.push(input);
      },
      cancel: async (input) => {
        failForms();
        log.cancels.push(input);
      },
    },
    mcp: {
      connect: async (input) => {
        log.connects.push(input);
        return options.mcp?.[input.server] ?? "connected";
      },
    },
    close: async () => {},
  };

  return {
    host,
    log,
    emit: (...list: HostEvent[]) => {
      queue.push(...list);
      poke();
    },
    end: () => {
      ended = true;
      poke();
    },
  };
}

export type FakeHost = ReturnType<typeof createFakeHost>;
```

Expected: 文件通过类型检查（它被 `tsconfig` 的 `test` 目录覆盖）。

- [ ] **Step 5: 运行测试与类型检查**

```bash
pnpm vitest run src/host.test.ts
pnpm typecheck
```

Expected: 两者通过。

---

## Task 3: 调用方改用 `HostApi`，迁移测试到内存假 host

**Files:**

- Modify: `src/forms.ts`、`src/mcp.ts`、`src/sessions.ts`
- Modify: `src/server.ts`、`test/helpers/e2e-app.ts`（用 `adaptSdk(...)` 包一层）
- Modify: `src/integration.test.ts`（第二个用例用 `adaptSdk`）
- Test: `src/forms.test.ts`、`src/mcp.test.ts`、`src/sessions.test.ts`

**Interfaces:**

- Consumes: `HostApi`、`adaptSdk`、`createFakeHost` from Task 2
- Produces:
  - `createForms(deps: { host: Pick<HostApi, "forms"> })`
  - `createMcpAccess(deps: { host: Pick<HostApi, "mcp">; store; oauth })`，`prepare` 的行为不变
  - `createSessions(deps: { host: Pick<HostApi, "events" | "sessions">; store; mcp; forms; model; directoryOf })`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/forms.test.ts src/mcp.test.ts src/sessions.test.ts src/host.test.ts src/app.test.ts`

- [ ] **Step 1: 迁移 forms 测试（先红）**

`src/forms.test.ts`：第 2 行导入改为

```ts
import { createForms, validateAnswer } from "./forms.ts";
import { createFakeHost, type FakeHostOptions } from "../test/helpers/fake-host.ts";
```

把 `const setup = ...` 整段替换为：

```ts
const setup = (options: FakeHostOptions = {}) => {
  const fake = createFakeHost(options);
  return { log: fake.log, forms: createForms({ host: fake.host }) };
};
```

并把 `describe("createForms", ...)` 里的断言更新为新的字段名与失败注入：

```ts
    expect(log.replies).toEqual([{ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } }]);
```

```ts
    expect(log.cancels).toEqual([{ sessionId: "ses_1", formId: "frm_1", message: "不需要了" }]);
```

```ts
    expect(log.cancels).toStrictEqual([{ sessionId: "ses_1", formId: "frm_1", message: undefined }]);
```

"maps an SDK failure to conflict" 用例改为：

```ts
  it("maps an SDK failure to conflict for both reply and cancel", async () => {
    const { forms } = setup({ failForms: true });
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "conflict" });
    expect(await forms.cancel("alice", "ses_1", "frm_1")).toEqual({ kind: "conflict" });
  });
```

Expected: 这些用例此时红灯（`createForms` 仍在调用 `host.session.form`）。

```bash
pnpm vitest run src/forms.test.ts
```

- [ ] **Step 2: 改写 `src/forms.ts`**

1. 导入：`import type { Host } from "./host.ts";` 改为 `import type { HostApi } from "./host.ts";`。
2. 删除整个 `type FormApi = { ... };`。
3. `createForms` 的签名与首行：

```ts
export function createForms(deps: { host: Pick<HostApi, "forms"> }) {
  const pending = new Map<string, Owner & { fields: FormField[] }>();
```

（删除 `const sdk = ...` 一行。）
4. `reply` 里的调用换成：

```ts
        await deps.host.forms.reply({ sessionId, formId, answer: parsed.data });
```

5. `cancel` 里的调用换成：

```ts
        await deps.host.forms.cancel({ sessionId, formId, message });
```

```bash
pnpm vitest run src/forms.test.ts
```

Expected: 全部通过。

- [ ] **Step 3: 迁移 mcp 测试（先红）**

`src/mcp.test.ts` 整体替换为（状态与异常的映射已搬到 `host.test.ts`，这里只测策略）：

```ts
import { describe, it, expect } from "vitest";
import { createMcpAccess } from "./mcp.ts";
import type { McpOutcome } from "./host.ts";
import { createFakeHost } from "../test/helpers/fake-host.ts";

const setup = (
  o: { servers?: string[]; tokens?: Record<string, string | null>; mcp?: Record<string, McpOutcome> } = {},
) => {
  const names = o.servers ?? ["a"];
  const tokenCalls: string[] = [];
  const fake = createFakeHost({ mcp: o.mcp });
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
      tokenCalls.push(name);
      return o.tokens && name in o.tokens ? o.tokens[name] : `tok-${name}`;
    },
  };
  return { fake, tokenCalls, mcp: createMcpAccess({ host: fake.host, store: store as any, oauth: oauth as any }) };
};

const prepare = (s: ReturnType<typeof setup>) => s.mcp.prepare("alice", "/ws/alice");

describe("createMcpAccess.prepare", () => {
  it("connects every OAuth server with its URL and token and reports ready", async () => {
    const s = setup({ servers: ["a", "b"] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.fake.log.connects).toEqual([
      { directory: "/ws/alice", server: "a", url: "http://a.local/mcp", token: "tok-a" },
      { directory: "/ws/alice", server: "b", url: "http://b.local/mcp", token: "tok-b" },
    ]);
  });

  it("fetches each token once and ignores servers without OAuth", async () => {
    const s = setup({ servers: ["a", "b"] });
    await prepare(s);
    expect(s.tokenCalls).toEqual(["a", "b"]);
  });

  it("is ready without touching the host when no OAuth server is registered", async () => {
    const s = setup({ servers: [] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.tokenCalls).toEqual([]);
    expect(s.fake.log.connects).toEqual([]);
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

  it("returns unavailable for a server the host could not connect, and still connects the others", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
    expect(s.fake.log.connects).toHaveLength(2);
  });

  it("prefers auth-required when one server needs auth and another is unavailable", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable", b: "needs-auth" } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["b"] });
  });

  it("lets a token lookup failure propagate", async () => {
    const fake = createFakeHost();
    const mcp = createMcpAccess({
      host: fake.host,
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

Expected: 红灯（`createMcpAccess` 仍在调用 `host.mcp.add/connect/list`，假 host 没有这些方法）。

```bash
pnpm vitest run src/mcp.test.ts
```

- [ ] **Step 4: 改写 `src/mcp.ts`**

整个文件替换为：

```ts
import type { HostApi } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";

export type McpResult =
  | { kind: "ready" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "unavailable"; servers: string[] };

export function createMcpAccess(deps: {
  host: Pick<HostApi, "mcp">;
  store: Pick<Store, "listMcpServers">;
  oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
}) {
  return {
    async prepare(userId: string, directory: string): Promise<McpResult> {
      const servers = deps.store.listMcpServers().filter((s) => s.oauth);

      const candidates: { name: string; url: string; token: string }[] = [];
      const missing: string[] = [];
      for (const s of servers) {
        const token = await deps.oauth.accessToken(userId, s.name);
        if (token) candidates.push({ name: s.name, url: s.url, token });
        else missing.push(s.name);
      }
      if (missing.length > 0) return { kind: "auth-required", servers: missing };

      const needsAuth: string[] = [];
      const unavailable: string[] = [];
      for (const c of candidates) {
        const outcome = await deps.host.mcp.connect({ directory, server: c.name, url: c.url, token: c.token });
        if (outcome === "needs-auth") needsAuth.push(c.name);
        else if (outcome === "unavailable") unavailable.push(c.name);
      }
      if (needsAuth.length > 0) return { kind: "auth-required", servers: needsAuth };
      if (unavailable.length > 0) return { kind: "unavailable", servers: unavailable };
      return { kind: "ready" };
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
```

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 全部通过。

- [ ] **Step 5: 迁移 sessions 测试（先红）**

`src/sessions.test.ts` 整个文件替换为：

```ts
import { describe, it, expect } from "vitest";
import { createSessions, sessionOf, type SendResult } from "./sessions.ts";
import { createForms, type Forms } from "./forms.ts";
import type { McpAccess, McpResult } from "./mcp.ts";
import { createFakeHost, type FakeHost } from "../test/helpers/fake-host.ts";

const fakeStore = { saveSession: () => {}, sessionOwner: () => "alice" };
const ready = { kind: "ready" } as const;

const makeSessions = (
  fake: FakeHost,
  over: { store?: object; mcp?: Pick<McpAccess, "prepare">; forms?: Pick<Forms, "observe" | "clear"> } = {},
) =>
  createSessions({
    host: fake.host,
    store: { ...fakeStore, ...over.store } as any,
    mcp: over.mcp ?? { prepare: async () => ready },
    forms: over.forms ?? createForms({ host: fake.host }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });

const sseOf = (result: SendResult) => {
  if (result.kind !== "started") throw new Error(`expected started, got ${result.kind}`);
  return result.sse;
};

const open = async (sessions: ReturnType<typeof makeSessions>, signal = new AbortController().signal) =>
  sseOf(await sessions.send("alice", "ses_1", "hi", signal));

const done = { type: "session.execution.succeeded", data: { sessionID: "ses_1" } };

const collect = async (body: NodeJS.ReadableStream) => {
  let out = "";
  for await (const chunk of body) out += chunk;
  return out;
};

const tick = () => new Promise((r) => setTimeout(r, 10));

const formCreated = (id = "frm_1", sessionID = "ses_1") => ({
  type: "form.created",
  data: {
    form: {
      id,
      sessionID,
      fields: [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: false }],
      metadata: { kind: "question" },
    },
  },
});

describe("sessionOf", () => {
  it("reads sessionID from data or from data.form", () => {
    expect(sessionOf({ type: "x", data: { sessionID: "a" } })).toBe("a");
    expect(sessionOf({ type: "x", data: { form: { sessionID: "b" } } })).toBe("b");
    expect(sessionOf({ type: "x", data: {} })).toBeUndefined();
  });
});

describe("create", () => {
  it("creates the Session in the user's Workspace and records its owner", async () => {
    const fake = createFakeHost();
    const saved: unknown[][] = [];
    const sessions = makeSessions(fake, { store: { saveSession: (...args: unknown[]) => saved.push(args) } });
    expect(await sessions.create("alice")).toBe("ses_1");
    expect(fake.log.created).toEqual([{ directory: "/ws/alice", title: "chat", model: { providerID: "p", id: "m" } }]);
    expect(saved).toEqual([["ses_1", "alice"]]);
  });
});

describe("run", () => {
  it("forwards only this session's events and stops at a terminal event", async () => {
    const fake = createFakeHost();
    fake.emit(
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "a" } },
      { type: "session.text.delta", data: { sessionID: "ses_2", delta: "x" } },
      { type: "form.created", data: { form: { sessionID: "ses_1", id: "frm_1" } } },
      done,
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    );
    fake.end();
    const out = await collect((await open(makeSessions(fake))).body);
    expect(out).toContain('"delta":"a"');
    expect(out).not.toContain('"delta":"x"');
    expect(out).toContain("frm_1");
    expect(out).not.toContain('"delta":"after"');
    expect(fake.log.interrupts).toEqual([]);
  });

  it("treats execution.interrupted as terminal and does not interrupt again", async () => {
    const fake = createFakeHost();
    fake.emit(
      { type: "session.execution.interrupted", data: { sessionID: "ses_1" } },
      { type: "session.text.delta", data: { sessionID: "ses_1", delta: "after" } },
    );
    fake.end();
    const out = await collect((await open(makeSessions(fake))).body);
    expect(out).toContain("session.execution.interrupted");
    expect(out).not.toContain('"delta":"after"');
    expect(fake.log.interrupts).toEqual([]);
  });

  it("interrupts the OpenCode run when the client disconnects before it ends", async () => {
    const fake = createFakeHost();
    const controller = new AbortController();
    controller.abort();
    await collect((await open(makeSessions(fake), controller.signal)).body);
    expect(fake.log.interrupts).toEqual(["ses_1"]);
  });

  it("prompts the Session with the user's text", async () => {
    const fake = createFakeHost();
    fake.emit(done);
    await collect((await open(makeSessions(fake))).body);
    expect(fake.log.prompts).toEqual([{ sessionId: "ses_1", text: "hi" }]);
  });
});

describe("Forms during a Run", () => {
  it("hands a created Form to the forms module while the Run is open", async () => {
    const fake = createFakeHost();
    const forms = createForms({ host: fake.host });
    const sse = await open(makeSessions(fake, { forms }));
    fake.emit(formCreated());
    await tick();
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(fake.log.replies).toEqual([{ sessionId: "ses_1", formId: "frm_1", answer: { q0: "README.md" } }]);
    fake.emit(done);
    fake.end();
    await collect(sse.body);
  });

  it("clears the Run's Forms when the Run ends", async () => {
    const fake = createFakeHost();
    const forms = createForms({ host: fake.host });
    const sse = await open(makeSessions(fake, { forms }));
    fake.emit(formCreated());
    await tick();
    fake.emit(done);
    fake.end();
    await collect(sse.body);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
  });
});

describe("send", () => {
  const send = (sessions: ReturnType<typeof makeSessions>) =>
    sessions.send("alice", "ses_1", "hi", new AbortController().signal);

  const recordingMcp = (result: McpResult = ready) => {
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
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fake, { store: { sessionOwner: () => "bob" }, mcp });
    expect(await send(sessions)).toEqual({ kind: "not-found" });
    expect(fake.log.prompts).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("returns busy while a Run is in progress, without preparing MCP again", async () => {
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    const sessions = makeSessions(fake, { mcp });
    const first = sseOf(await send(sessions));
    expect(await send(sessions)).toEqual({ kind: "busy" });
    expect(calls).toHaveLength(1);
    fake.emit(done);
    fake.end();
    await collect(first.body);
  });

  it("prepares MCP for the user's Workspace before starting the Run", async () => {
    const fake = createFakeHost();
    const { calls, mcp } = recordingMcp();
    fake.emit(done);
    await collect(sseOf(await send(makeSessions(fake, { mcp }))).body);
    expect(calls).toEqual([["alice", "/ws/alice"]]);
  });

  it("lets exactly one of two concurrent sends start", async () => {
    const fake = createFakeHost();
    const slow = {
      prepare: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return ready;
      },
    };
    const sessions = makeSessions(fake, { mcp: slow });
    const results = await Promise.all([send(sessions), send(sessions)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["busy", "started"]);
    fake.emit(done);
    fake.end();
    await collect(sseOf(results.find((r) => r.kind === "started")!).body);
  });

  it("returns auth-required with the servers and releases the Session", async () => {
    let result: McpResult = { kind: "auth-required", servers: ["s"] };
    const fake = createFakeHost();
    const sessions = makeSessions(fake, { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "auth-required", servers: ["s"] });
    expect(fake.log.prompts).toEqual([]);
    result = ready;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("returns mcp-unavailable with the servers, does not start the Run, and releases the Session", async () => {
    let result: McpResult = { kind: "unavailable", servers: ["s"] };
    const fake = createFakeHost();
    const sessions = makeSessions(fake, { mcp: { prepare: async () => result } });
    expect(await send(sessions)).toEqual({ kind: "mcp-unavailable", servers: ["s"] });
    expect(fake.log.prompts).toEqual([]);
    result = ready;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session when preparing MCP throws", async () => {
    let fail = true;
    const fake = createFakeHost();
    const sessions = makeSessions(fake, {
      mcp: {
        prepare: async () => {
          if (fail) throw new Error("token endpoint down");
          return ready;
        },
      },
    });
    await expect(send(sessions)).rejects.toThrow("token endpoint down");
    fail = false;
    fake.emit(done);
    await collect(sseOf(await send(sessions)).body);
  });

  it("releases the Session once the Run ends", async () => {
    const fake = createFakeHost();
    fake.emit(done, done);
    const sessions = makeSessions(fake);
    await collect(sseOf(await send(sessions)).body);
    await collect(sseOf(await send(sessions)).body);
  });
});
```

Expected: 红灯（`createSessions` 仍在调用 `host.events.subscribe` 等旧形状）。

```bash
pnpm vitest run src/sessions.test.ts
```

- [ ] **Step 6: 改写 `src/sessions.ts`**

1. 导入：`import type { Host } from "./host.ts";` 改为 `import type { HostApi, HostEvent } from "./host.ts";`。
2. `sessionOf` 的签名改为：

```ts
export const sessionOf = (event: HostEvent): string | undefined => event.data?.sessionID ?? event.data?.form?.sessionID;
```

3. `createSessions` 的 `host` 依赖改为 `host: Pick<HostApi, "events" | "sessions">;`。
4. `startRun` 里：

```ts
      const events = deps.host.events(AbortSignal.any([signal, local.signal]))[Symbol.asyncIterator]();
```

```ts
        await deps.host.sessions.prompt({ sessionId, text });
```

```ts
          await deps.host.sessions
            .interrupt(sessionId)
            .catch((err: unknown) => console.error("interrupt failed:", err));
```

5. `create` 里：

```ts
      const session = await deps.host.sessions.create({ directory, title: "chat", model: deps.model });
```

```bash
pnpm vitest run src/sessions.test.ts
```

Expected: 全部通过。

- [ ] **Step 7: 更新装配处与集成用例**

`src/server.ts`：导入改为 `import { createHost, adaptSdk } from "./host.ts";`；`const host = await createHost({...});` 改为 `const host = adaptSdk(await createHost({...}));`。

`test/helpers/e2e-app.ts`：导入改为 `import { createHost, adaptSdk } from "../../src/host.ts";`；`const host = await createHost({ isolatedHome: join(root, "home"), providers });` 改为 `const host = adaptSdk(await createHost({ isolatedHome: join(root, "home"), providers }));`。

`src/integration.test.ts`：导入改为 `import { createHost, adaptSdk } from "./host.ts";`；第二个用例（`MCP access against the real SDK`）里 `createMcpAccess({ host, store, oauth })` 改为 `createMcpAccess({ host: adaptSdk(host), store, oauth })`。第一个用例保持不变（仍直接用原始 SDK）。

- [ ] **Step 8: 运行测试与类型检查**

```bash
pnpm vitest run src/forms.test.ts src/mcp.test.ts src/sessions.test.ts src/host.test.ts src/app.test.ts
pnpm typecheck
```

Expected: 全部通过；类型检查证明所有调用点都已迁移。

---

## Task 4: 机械改名、`createSdk`、收尾与完整验证

**Files:**

- Modify: `src/host.ts`
- Modify: `src/forms.ts`、`src/mcp.ts`、`src/sessions.ts`、`test/helpers/fake-host.ts`（`HostApi` → `Host`）
- Modify: `src/server.ts`、`test/helpers/e2e-app.ts`、`src/integration.test.ts`、`scripts/spike-gates.ts`
- Modify: `.scratch/hello-plugin-spike.ts`、`.scratch/ask-probe.ts`、`.scratch/form-spike.ts`、`.scratch/isolation-spike.ts`、`.scratch/mcp-failure-spike.ts`（它们要用原始 SDK，仅保持可运行）

**Interfaces:**

- Consumes: Task 2、3 的全部产出
- Produces:
  - `src/host.ts` 导出：`Host`（窄 interface）、`HostEvent`、`McpOutcome`、`Sdk`（SDK 类型别名）、`adaptSdk(sdk: Sdk): Host`、`createSdk(options): Promise<Sdk>`、`createHost(options): Promise<Host>`、`HostOptions`、`LogEntry`

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E 命令见顶部 Checks

- [ ] **Step 1: 改名与拆分 `createSdk`**

`src/host.ts`：

1. `export type Host = Awaited<ReturnType<typeof OpenCode.create>>;` 改为 `export type Sdk = Awaited<ReturnType<typeof OpenCode.create>>;`。
2. 把追加的 `HostApi` 全部改名为 `Host`（类型定义与 `adaptSdk` 的返回类型），`adaptSdk(sdk: Host)` 的参数类型改为 `Sdk`。
3. 把原来的 `export async function createHost(options: HostOptions = {}): Promise<Host> {` 改为 `export async function createSdk(options: HostOptions = {}): Promise<Sdk> {`（函数体不变）。
4. 在 `createSdk` 之后新增：

```ts
export async function createHost(options: HostOptions = {}): Promise<Host> {
  return adaptSdk(await createSdk(options));
}
```

其它文件：`src/forms.ts`、`src/mcp.ts`、`src/sessions.ts`、`test/helpers/fake-host.ts`、`src/host.test.ts`（如有引用）里的 `HostApi` 一律改为 `Host`。

- [ ] **Step 2: 收回装配处的过渡写法，原始 SDK 的使用者改用 `createSdk`**

`src/server.ts`：导入改回 `import { createHost } from "./host.ts";`，`const host = adaptSdk(await createHost({...}));` 改回 `const host = await createHost({...});`。

`test/helpers/e2e-app.ts`：同样改回 `createHost`、去掉 `adaptSdk`。

`src/integration.test.ts`：导入改为 `import { createHost, createSdk } from "./host.ts";`；第一个用例里的 `createHost(` 改为 `createSdk(`；第二个用例里 `createHost(` 保持，`createMcpAccess({ host: adaptSdk(host), store, oauth })` 改回 `createMcpAccess({ host, store, oauth })`。

`scripts/spike-gates.ts`：导入里的 `createHost` 改为 `createSdk`，两处调用 `createHost(options)` 改为 `createSdk(options)`。

`.scratch` 的 5 个脚本：把 `import { createHost } from "../src/host.ts";` 改为 `import { createSdk as createHost } from "../src/host.ts";`（保持其余内容不变，它们要用原始 SDK）。

- [ ] **Step 3: 确认 SDK 只出现在 `host.ts`**

```bash
git grep -nE "createSdk" -- src ':!src/host.ts' ':!src/*.test.ts'
git grep -nE "host\.(mcp\.(add|list)|events\.subscribe|session\.)|\.session\.form|OpenCode" -- src ':!src/host.ts' ':!src/*.test.ts'
git grep -nE "HostApi" -- src test scripts
```

Expected: 三条都无输出（`test/` 与 `scripts/` 对原始 SDK 的使用不在检查范围内）。

- [ ] **Step 4: 全量验证**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查干净；单元测试全部通过（`host.test.ts` 新增 15 个用例，`mcp.test.ts` 由 15 个变为 8 个，`sessions.test.ts` 新增 `create` 与 `prompts` 两个用例）；E2E 默认跳过。

- [ ] **Step 5: E2E（真实 OpenCode）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts
```

Expected: `form-flow` 4 个、`sse-http` 1 个全部通过，证明 `HTTP → sessions → adaptSdk → 真实 SDK → 事件 → forms` 整条链路没有回退。

- [ ] **Step 6: 真实 SDK 集成用例**

```bash
pnpm vitest run src/integration.test.ts
```

Expected: 2 个用例通过。第二个用例走的是 `createHost`（真实的 `adaptSdk`），三种结果（`ready` / `auth-required` / `unavailable`）与此前一致，证明 `adaptSdk` 的状态映射对真实 SDK 成立。若冷启动偶发超时（已知缺口 ②），记录后重跑，不要改断言迁就。

浏览器验证：跳过，本次不涉及前端。
