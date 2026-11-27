# 01: playground 聊天界面

**Goal:** 在仓库内新增一个本地开发用的 playground 前端，通过同源代理连接现有网关，发送消息并把 agent 的流式回复显示在界面上。

**Architecture:** `playground/` 是一个 pnpm workspace 子包（Vite + React + TypeScript）。开发时 Vite dev server（`5173`）把 `/workspace` 与 `/sessions` 代理到网关（`http://127.0.0.1:4400`），让浏览器请求同源，cookie 鉴权直接生效，网关不需要改动。前端分三层：纯函数层（SSE 解析、回复归约、错误文案，全部可单测）、`api.ts` 的 fetch 客户端、`App.tsx` 的状态与渲染。数据流：页面加载 → `POST /workspace` → `POST /sessions` → 用户发送 → `POST /sessions/:id/messages` → 逐帧读取 SSE → `parseSse` → `applyEvent` → 渲染。

**Tech Stack:** pnpm workspace、Vite、React 19、TypeScript（strict）、Vitest（沿用根项目）。

**Spec:** 无独立 spec。需求来自对话中的 grill 结论（Q1–Q8，全部按推荐确认）。

**Ticket:** 无独立 ticket，本计划即唯一工作单元。

**Global Constraints:**

- 不修改 `src/`、`test/`、`scripts/` 与 `Dockerfile`。网关不加 CORS，不由 Koa 托管 playground。（Q1、Q7）
- playground 仅用于本地开发：不进入 Docker 镜像。（Q7）
- 鉴权：`admin-token` 由页面输入后写入同源 cookie，不改变后端的 cookie 读取方式。（Q2）
- 功能范围：发送文本、逐 `session.text.delta` 流式追加、终止状态显示、错误提示（401 / 404 / 409 / 428 / 502）、停止生成、新建会话。不做 Form 回答、OAuth 跳转、Skill / MCP 管理。（Q3）**（"不做 Form 回答"已由修订 1 取代）**
- 流式期间禁用输入与发送，停止按钮可用。同一会话同一时刻只允许一个 Run。（Q3）
- 会话只保存在内存中，刷新即丢失。服务端没有历史接口，不做本地持久化。（Q4）
- 页面加载时自动调用一次 `POST /workspace`，再 `POST /sessions`。（Q5）
- 界面文案使用"会话"，不使用"chat"。（`CONTEXT.md`）
- `form.created` 等 Form 事件在 `applyEvent` 中被忽略。若 agent 发起 Form，Run 会挂起，用户只能点"停止生成"。这是已接受的限制。（Q3）**（已由修订 1 取代）**
- 不要使用 `React.StrictMode`，否则开发模式下页面加载会重复创建会话。
- 不写 ADR，不改 `CONTEXT.md`。
- 验证：纯逻辑用 Vitest；UI 与前后端联调用手动冒烟（按 Q8-A），在 Task 7 记录结果。

**Checks:**

- `pnpm typecheck`（根项目，不得因本计划新增错误）
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run playground/src/<file>.test.ts`（聚焦）
- `pnpm test`（全量，E2E 默认跳过）

---

## Task 1: 工程骨架

**Files:**

- Modify: `pnpm-workspace.yaml`
- Modify: `package.json`（根，`scripts` 节）
- Create: `playground/package.json`
- Create: `playground/tsconfig.json`
- Create: `playground/index.html`
- Create: `playground/src/main.tsx`

**Interfaces:**

- Consumes: 无
- Produces: workspace 包名 `bv-agent-playground`；根脚本 `pnpm playground`（启动 dev server）；`pnpm --filter bv-agent-playground <script>` 可用的 `dev`、`typecheck`、`build` 脚本

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 登记 workspace 包**

`pnpm-workspace.yaml` 改为：

```yaml
packages:
  - playground

allowBuilds:
  '@parcel/watcher': true
  esbuild: true
```

Expected: `pnpm ls -r --depth -1` 同时列出根项目和 `bv-agent-playground`。

- [ ] **Step 2: 创建 playground 包配置**

`playground/package.json`：

```json
{
  "name": "bv-agent-playground",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "typecheck": "tsc --noEmit"
  }
}
```

`playground/tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

Expected: 两个文件存在，且 JSON 合法。

- [ ] **Step 3: 安装依赖**

```bash
pnpm --filter bv-agent-playground add react react-dom
pnpm --filter bv-agent-playground add -D vite @vitejs/plugin-react @types/react @types/react-dom
```

Expected: `pnpm-lock.yaml` 被更新，`playground/node_modules` 生成。

- [ ] **Step 4: 增加根脚本**

根 `package.json` 的 `scripts` 中，在 `"gates"` 之后加入一行（注意前一行补逗号）：

```json
    "gates": "tsx scripts/spike-gates.ts",
    "playground": "pnpm --filter bv-agent-playground dev"
```

Expected: `pnpm playground --help` 不报"缺少脚本"；`package.json` 仍是合法 JSON。

- [ ] **Step 5: 放入占位页面**

`playground/index.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>bv-agent playground</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`playground/src/main.tsx`：

```tsx
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(<h1>bv-agent playground</h1>);
```

Expected: 文件存在。页面内容在 Task 7 中替换。

- [ ] **Step 6: 检查类型与 git 忽略**

```bash
pnpm typecheck
pnpm --filter bv-agent-playground typecheck
git status --short
```

Expected: 两条 typecheck 都通过；`git status` 中不出现 `playground/node_modules`。若出现，在根 `.gitignore` 中加入 `playground/node_modules` 与 `playground/dist`。

> 浏览器验证：本任务只渲染一行占位文本，没有行为，跳过。

---

## Task 2: 同源代理

**Files:**

- Create: `playground/vite.config.ts`

**Interfaces:**

- Consumes: 网关监听 `http://127.0.0.1:4400`（`config.ts` 的 `PORT` 默认值）
- Produces: 浏览器访问 `http://localhost:5173/workspace` 与 `/sessions/**` 时转发到网关

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- 手动：`curl` 验证代理（见 Step 3）

- [ ] **Step 1: 写入代理配置**

`playground/vite.config.ts`：

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const gateway = "http://127.0.0.1:4400";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/workspace": gateway,
      "/sessions": gateway,
    },
  },
});
```

Expected: 配置文件被 Vite 加载，无报错。

- [ ] **Step 2: 启动网关与 playground**

终端 A（使用已配置好环境变量的网关，`BACKEND_ME_URL`、`TOKEN_KEY`、`MODEL_PROVIDER`、`MODEL_ID` 等）：

```bash
pnpm dev
```

终端 B：

```bash
pnpm playground
```

Expected: 网关输出 `bv-agent listening on http://127.0.0.1:4400`；Vite 输出 `http://localhost:5173/`。

- [ ] **Step 3: 验证代理确实转发到网关**

```bash
curl -i -X POST http://localhost:5173/sessions
```

Expected: 返回 `401` 且 body 为 `{"error":"unauthorized"}`。这说明请求由网关返回，而不是 Vite 的 404。

> 浏览器验证：本任务只验证转发，不涉及 UI，用 `curl` 足够，跳过。

---

## Task 3: SSE 帧解析（纯函数）

**Files:**

- Create: `playground/src/sse.test.ts`
- Create: `playground/src/sse.ts`

**Interfaces:**

- Consumes: 网关 SSE 格式：`data: <json>\n\n`，心跳帧为 `: ping\n\n`
- Produces: `parseSse(buffer: string): { events: StreamEvent[]; rest: string }`；`type StreamEvent = { type: string; data?: any }`

**Checks:**

- `pnpm vitest run playground/src/sse.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的行为测试**

`playground/src/sse.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { parseSse } from "./sse.ts";

describe("parseSse", () => {
  it("returns complete data frames and keeps the trailing partial frame", () => {
    const first = parseSse('data: {"type":"a"}\n\ndata: {"ty');
    expect(first).toEqual({ events: [{ type: "a" }], rest: 'data: {"ty' });

    const second = parseSse(first.rest + 'pe":"b"}\n\n');
    expect(second).toEqual({ events: [{ type: "b" }], rest: "" });
  });

  it("ignores heartbeat comments", () => {
    expect(parseSse(": ping\n\n")).toEqual({ events: [], rest: "" });
  });
});
```

Expected: 测试因 `./sse.ts` 不存在而失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/sse.test.ts
```

Expected: 失败原因是模块缺失，而不是断言错误。

- [ ] **Step 3: 写最小实现**

`playground/src/sse.ts`：

```ts
export type StreamEvent = { type: string; data?: any };

export function parseSse(buffer: string): { events: StreamEvent[]; rest: string } {
  const frames = buffer.split("\n\n");
  const rest = frames.pop() ?? "";
  const events = frames
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => JSON.parse(frame.slice("data: ".length)) as StreamEvent);
  return { events, rest };
}
```

Expected: 文件存在，只导出上述两项。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run playground/src/sse.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 两个测试通过；类型检查通过。

> 浏览器验证：纯函数，单元测试已覆盖，跳过。

---

## Task 4: 回复归约（纯函数）

**Files:**

- Create: `playground/src/reply.test.ts`
- Create: `playground/src/reply.ts`

**Interfaces:**

- Consumes: `StreamEvent`（来自 `./sse.ts`）
- Produces:
  - `type ReplyStatus = "streaming" | "succeeded" | "failed" | "interrupted"`
  - `type Reply = { text: string; status: ReplyStatus }`
  - `type Message = { role: "user"; text: string } | { role: "agent"; reply: Reply }`
  - `applyEvent(reply: Reply, event: StreamEvent): Reply`
  - `updateLastAgent(messages: Message[], update: (reply: Reply) => Reply): Message[]`

**Checks:**

- `pnpm vitest run playground/src/reply.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的行为测试**

`playground/src/reply.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { applyEvent, updateLastAgent, type Message, type Reply } from "./reply.ts";

const streaming: Reply = { text: "", status: "streaming" };

describe("applyEvent", () => {
  it("appends text deltas while streaming", () => {
    const once = applyEvent(streaming, { type: "session.text.delta", data: { delta: "你" } });
    const twice = applyEvent(once, { type: "session.text.delta", data: { delta: "好" } });
    expect(twice).toEqual({ text: "你好", status: "streaming" });
  });

  it("marks the reply with the terminal event", () => {
    expect(applyEvent(streaming, { type: "session.execution.succeeded" }).status).toBe("succeeded");
    expect(applyEvent(streaming, { type: "session.execution.failed" }).status).toBe("failed");
    expect(applyEvent(streaming, { type: "session.execution.interrupted" }).status).toBe("interrupted");
  });

  it("ignores unrelated events such as form.created", () => {
    expect(applyEvent(streaming, { type: "form.created", data: { form: { id: "frm_1" } } })).toBe(streaming);
  });
});

describe("updateLastAgent", () => {
  it("updates only the trailing agent message", () => {
    const messages: Message[] = [
      { role: "user", text: "hi" },
      { role: "agent", reply: streaming },
    ];
    const next = updateLastAgent(messages, (r) => ({ ...r, text: "x" }));
    expect(next[1]).toEqual({ role: "agent", reply: { text: "x", status: "streaming" } });
    expect(next[0]).toBe(messages[0]);
  });

  it("leaves the list unchanged when the last message is from the user", () => {
    const messages: Message[] = [{ role: "user", text: "hi" }];
    expect(updateLastAgent(messages, (r) => r)).toBe(messages);
  });
});
```

Expected: 测试因 `./reply.ts` 不存在而失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/reply.test.ts
```

Expected: 失败原因是模块缺失。

- [ ] **Step 3: 写最小实现**

`playground/src/reply.ts`：

```ts
import type { StreamEvent } from "./sse.ts";

export type ReplyStatus = "streaming" | "succeeded" | "failed" | "interrupted";
export type Reply = { text: string; status: ReplyStatus };
export type Message = { role: "user"; text: string } | { role: "agent"; reply: Reply };

const TERMINAL: Record<string, ReplyStatus> = {
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
  "session.execution.interrupted": "interrupted",
};

export function applyEvent(reply: Reply, event: StreamEvent): Reply {
  if (event.type === "session.text.delta") return { ...reply, text: reply.text + event.data.delta };
  const status = TERMINAL[event.type];
  return status ? { ...reply, status } : reply;
}

export function updateLastAgent(messages: Message[], update: (reply: Reply) => Reply): Message[] {
  const last = messages.length - 1;
  const message = messages[last];
  if (message?.role !== "agent") return messages;
  return [...messages.slice(0, last), { role: "agent", reply: update(message.reply) }];
}
```

Expected: 文件存在。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run playground/src/reply.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 测试全部通过；类型检查通过。

> 浏览器验证：纯函数，单元测试已覆盖，跳过。

---

## Task 5: 错误文案（纯函数）

**Files:**

- Create: `playground/src/errors.test.ts`
- Create: `playground/src/errors.ts`

**Interfaces:**

- Consumes: 网关失败响应的状态码与 body（`{ error?: string; servers?: string[] }`）
- Produces: `failureMessage(status: number, body: FailureBody): string`；`type FailureBody = { error?: string; servers?: string[] }`

**Checks:**

- `pnpm vitest run playground/src/errors.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的行为测试**

`playground/src/errors.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { failureMessage } from "./errors.ts";

describe("failureMessage", () => {
  it("explains unauthorized requests", () => {
    expect(failureMessage(401, { error: "unauthorized" })).toBe("未登录或 admin-token 无效，请重新填写 token");
  });

  it("explains a busy session", () => {
    expect(failureMessage(409, { error: "session is busy" })).toBe("当前会话正在回复中，请等待或停止");
  });

  it("lists the MCP servers that need authorization", () => {
    expect(failureMessage(428, { servers: ["jira", "wiki"] })).toContain("jira、wiki");
  });

  it("lists the MCP servers that are unavailable", () => {
    expect(failureMessage(502, { servers: ["jira"] })).toContain("jira");
  });

  it("falls back to the server message or the status code", () => {
    expect(failureMessage(500, {})).toBe("请求失败（500）");
    expect(failureMessage(404, { error: "not found" })).toBe("会话不存在，请新建会话");
  });
});
```

Expected: 测试因 `./errors.ts` 不存在而失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/errors.test.ts
```

Expected: 失败原因是模块缺失。

- [ ] **Step 3: 写最小实现**

`playground/src/errors.ts`：

```ts
export type FailureBody = { error?: string; servers?: string[] };

export function failureMessage(status: number, body: FailureBody): string {
  const servers = (body.servers ?? []).join("、");
  switch (status) {
    case 401:
      return "未登录或 admin-token 无效，请重新填写 token";
    case 404:
      return "会话不存在，请新建会话";
    case 409:
      return "当前会话正在回复中，请等待或停止";
    case 428:
      return `需要先完成授权：${servers}（playground 暂不支持在页面授权）`;
    case 502:
      return `MCP 不可用：${servers}`;
    default:
      return body.error ?? `请求失败（${status}）`;
  }
}
```

Expected: 文件存在。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run playground/src/errors.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 测试全部通过；类型检查通过。

> 浏览器验证：纯函数，单元测试已覆盖，跳过。

---

## Task 6: API 客户端

**Files:**

- Create: `playground/src/api.test.ts`
- Create: `playground/src/api.ts`

**Interfaces:**

- Consumes: `parseSse`、`StreamEvent`（`./sse.ts`）；`failureMessage`、`FailureBody`（`./errors.ts`）
- Produces:
  - `setAdminToken(token: string): void`：写入同源 cookie `admin-token`
  - `provisionWorkspace(): Promise<void>`：`POST /workspace`
  - `createSession(): Promise<string>`：`POST /sessions`，返回 `sessionId`
  - `sendMessage(sessionId: string, text: string, signal: AbortSignal, onEvent: (event: StreamEvent) => void): Promise<void>`：`POST /sessions/:id/messages`，逐事件回调，流结束时 resolve
  - `readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: StreamEvent) => void): Promise<void>`

**Checks:**

- `pnpm vitest run playground/src/api.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的行为测试（分片帧）**

`playground/src/api.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { readEvents } from "./api.ts";

describe("readEvents", () => {
  it("emits events even when a frame is split across chunks", async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"a"}\n\ndata: {"ty'));
        controller.enqueue(encoder.encode('pe":"b"}\n\n'));
        controller.close();
      },
    });

    const seen: string[] = [];
    await readEvents(body, (event) => seen.push(event.type));
    expect(seen).toEqual(["a", "b"]);
  });
});
```

Expected: 测试因 `./api.ts` 不存在而失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/api.test.ts
```

Expected: 失败原因是模块缺失。

- [ ] **Step 3: 写最小实现**

`playground/src/api.ts`：

```ts
import { failureMessage, type FailureBody } from "./errors.ts";
import { parseSse, type StreamEvent } from "./sse.ts";

async function fail(res: Response): Promise<Error> {
  const body: FailureBody = await res.json().catch(() => ({}));
  return new Error(failureMessage(res.status, body));
}

export function setAdminToken(token: string) {
  document.cookie = `admin-token=${token}; path=/`;
}

export async function provisionWorkspace(): Promise<void> {
  const res = await fetch("/workspace", { method: "POST" });
  if (!res.ok) throw await fail(res);
}

export async function createSession(): Promise<string> {
  const res = await fetch("/sessions", { method: "POST" });
  if (!res.ok) throw await fail(res);
  return (await res.json()).sessionId;
}

export async function sendMessage(
  sessionId: string,
  text: string,
  signal: AbortSignal,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!res.ok) throw await fail(res);
  await readEvents(res.body!, onEvent);
}

export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: StreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSse(buffer);
    buffer = parsed.rest;
    parsed.events.forEach(onEvent);
  }
}
```

Expected: 文件存在。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run playground/src/api.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 测试通过；类型检查通过。

> 浏览器验证：fetch 包装的端到端行为在 Task 7 的手动冒烟中一并验证，本任务跳过。

---

## Task 7: 聊天界面

**Files:**

- Create: `playground/src/App.tsx`
- Create: `playground/src/styles.css`
- Modify: `playground/src/main.tsx`（替换 Task 1 的占位内容）

**Interfaces:**

- Consumes: `setAdminToken`、`provisionWorkspace`、`createSession`、`sendMessage`（`./api.ts`）；`applyEvent`、`updateLastAgent`、`Message`、`Reply`（`./reply.ts`）
- Produces: 默认导出 `App` 组件（具名导出 `App`）

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- `pnpm --filter bv-agent-playground build`

- [ ] **Step 1: 写 App 组件**

`playground/src/App.tsx`：

```tsx
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createSession, provisionWorkspace, sendMessage, setAdminToken } from "./api.ts";
import { applyEvent, updateLastAgent, type Message } from "./reply.ts";

const STATUS_LABEL = { failed: "失败", interrupted: "已停止" } as const;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App() {
  const [token, setToken] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const bootstrap = async () => {
    try {
      await provisionWorkspace();
      setSessionId(await createSession());
      setMessages([]);
      setReady(true);
    } catch (err) {
      setError(errorText(err));
    }
  };

  useEffect(() => {
    void bootstrap();
  }, []);

  const login = async (e: FormEvent) => {
    e.preventDefault();
    setAdminToken(token);
    setError(null);
    await bootstrap();
  };

  const newSession = async () => {
    setError(null);
    try {
      setSessionId(await createSession());
      setMessages([]);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || !sessionId || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    setInput("");
    setError(null);
    setBusy(true);
    setMessages((m) => [...m, { role: "user", text }, { role: "agent", reply: { text: "", status: "streaming" } }]);
    try {
      await sendMessage(sessionId, text, controller.signal, (event) =>
        setMessages((m) => updateLastAgent(m, (r) => applyEvent(r, event))),
      );
    } catch (err) {
      const stopped = controller.signal.aborted;
      if (!stopped) setError(errorText(err));
      setMessages((m) => updateLastAgent(m, (r) => ({ ...r, status: stopped ? "interrupted" : "failed" })));
    } finally {
      abort.current = null;
      setBusy(false);
    }
  };

  if (!ready) {
    return (
      <main>
        <h1>bv-agent playground</h1>
        {error && <p role="alert">{error}</p>}
        <form onSubmit={login}>
          <label>
            admin-token
            <input value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <button type="submit" disabled={!token}>
            进入
          </button>
        </form>
      </main>
    );
  }

  return (
    <main>
      <header>
        <h1>bv-agent playground</h1>
        <button onClick={newSession} disabled={busy}>
          新建会话
        </button>
      </header>
      <section>
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="user">
              {m.text}
            </div>
          ) : (
            <div key={i} className="agent">
              {m.reply.text}
              {m.reply.status in STATUS_LABEL && <em>（{STATUS_LABEL[m.reply.status as keyof typeof STATUS_LABEL]}）</em>}
            </div>
          ),
        )}
      </section>
      {error && <p role="alert">{error}</p>}
      <form onSubmit={send}>
        <input value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} placeholder="输入消息" />
        {busy ? (
          <button type="button" onClick={() => abort.current?.abort()}>
            停止生成
          </button>
        ) : (
          <button type="submit" disabled={!input.trim()}>
            发送
          </button>
        )}
      </form>
    </main>
  );
}
```

Expected: 文件存在；`STATUS_LABEL` 只对 `failed` 与 `interrupted` 显示标签，`succeeded` 与 `streaming` 不显示。

- [ ] **Step 2: 写样式**

`playground/src/styles.css`：

```css
main {
  max-width: 720px;
  margin: 0 auto;
  font-family: system-ui, sans-serif;
}

.user {
  text-align: right;
  margin: 8px 0;
}

.agent {
  white-space: pre-wrap;
  margin: 8px 0;
}

form {
  display: flex;
  gap: 8px;
}

form input {
  flex: 1;
}
```

Expected: 文件存在。

- [ ] **Step 3: 替换入口**

`playground/src/main.tsx`：

```tsx
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
```

Expected: 不使用 `StrictMode`；页面不再显示占位标题。

- [ ] **Step 4: 类型检查与构建**

```bash
pnpm --filter bv-agent-playground typecheck
pnpm --filter bv-agent-playground build
```

Expected: 两条命令都通过；`playground/dist` 生成。

- [ ] **Step 5: 手动冒烟（浏览器，按 Q8-A）**

前置：网关（`pnpm dev`）与 playground（`pnpm playground`）都在运行，并且手上有一个有效的 `admin-token`。

1. 打开 `http://localhost:5173`。
   Expected: 显示 token 输入框，并提示"未登录或 admin-token 无效，请重新填写 token"。
2. 粘贴有效的 `admin-token`，点击"进入"。
   Expected: 进入聊天界面，无错误提示。开发者工具 Network 中 `POST /workspace` 与 `POST /sessions` 都返回 200。
3. 发送"请只回复：你好"。
   Expected: 右侧出现用户消息；左侧 agent 回复逐段增长（至少能观察到多次更新），最终包含"你好"，无"（失败）"标签；输入框恢复可用。
4. 发送长问题，在回复过程中点击"停止生成"。
   Expected: 流式立即停止，回复末尾显示"（已停止）"；输入框与发送按钮恢复。
5. 刷新页面。
   Expected: 无需重新填 token 即可进入（cookie 保留）；旧消息消失（符合 Q4）。
6. 点击"新建会话"。
   Expected: 消息列表清空，会话切换成功。

把每一步的实际结果记录在本计划末尾的"手动冒烟记录"中（Task 8 中填写）。

---

## Task 8: 全量验证与收尾

**Files:**

- Modify: `.scratch/playground/plans/01-playground-chat.md`（末尾追加"手动冒烟记录"）

**Interfaces:**

- Consumes: Task 1–7 的全部产物
- Produces: 通过的全量检查与冒烟记录

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm --filter bv-agent-playground build`
- `pnpm test`（全量，包括 `playground/src` 下的测试）

- [ ] **Step 1: 运行全部自动检查**

```bash
pnpm typecheck
pnpm --filter bv-agent-playground typecheck
pnpm --filter bv-agent-playground build
pnpm test
```

Expected: 全部通过。`test/*.e2e.test.ts` 默认跳过（需要 `E2E=1`），不计为失败。

- [ ] **Step 2: 确认没有越界改动**

```bash
git status --short
git diff --stat -- src test scripts Dockerfile
```

Expected: `git diff --stat` 对 `src`、`test`、`scripts`、`Dockerfile` 没有输出；只出现 `pnpm-workspace.yaml`、`package.json`、`pnpm-lock.yaml`、`playground/` 与 `.scratch/playground/`。

- [ ] **Step 3: 记录手动冒烟结果**

在本文件末尾追加：

```markdown
## 手动冒烟记录

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 1 未登录提示 | | |
| 2 进入聊天 | | |
| 3 流式回复 | | |
| 4 停止生成 | | |
| 5 刷新后免登录 | | |
| 6 新建会话 | | |
```

Expected: 六行结果都已填写。任何不符合 Expected 的步骤都要在"备注"中说明，并回到对应 Task 修复，不得直接跳过。

---

## 设计决策映射

| 决策 | 落地位置 |
| ---- | ---- |
| Q1 位置与技术栈 | Task 1、Task 2 |
| Q2 admin-token 写入 cookie | Task 6 `setAdminToken`、Task 7 `login` |
| Q3 范围与停止生成 | Task 3–5（事件、错误）、Task 7（禁用、停止） |
| Q4 会话只存内存 | Task 7 `bootstrap` / `newSession` |
| Q5 页面加载自动初始化 | Task 7 `useEffect(bootstrap)` |
| Q6 pnpm workspace 子包 | Task 1 |
| Q7 仅本地开发 | Global Constraints，Task 7 不引入 Docker 或 Koa 静态托管 |
| Q8 纯逻辑单测 + 手动冒烟 | Task 3–6 的测试，Task 7 Step 5 的冒烟清单 |

## 假设与未决问题

- **假设 1：** Q8 选择的是手动冒烟，与 `writing-plans` 默认的"无头 Playwright 脚本"不同。这里遵从了 Q8 的决定。若之后需要自动化，应单独开一个 ticket。
- **假设 2：** 执行者手上有能通过 `BACKEND_ME_URL` 校验的有效 `admin-token`，并且网关的 `.env`（或环境变量）已配置完成。
- **假设 3：** `pnpm-workspace.yaml` 加入 `packages` 后，根项目仍被 pnpm 视为 workspace 成员。Task 1 Step 1 的 `pnpm ls -r --depth -1` 会验证这一点，若根项目丢失，需要显式在 `packages` 中加入 `"."`。
- **未决问题：** 无。所有设计分支已在 Q1–Q8 中确定。

---

请审阅本计划。确认无误后回复"批准"，我再进入第三阶段执行（`executing-plans`）。在批准之前，我不会修改任何应用代码。若需要修改，请直接指出要改的 Task 或步骤。

## 手动冒烟记录

执行环境：网关使用假 `/me` 服务（`BACKEND_ME_URL` 指向本地 9100），`admin-token` 为任意非空字符串；模型调用可正常返回。

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 1 未登录提示 | 通过 | 显示"未登录或 admin-token 无效，请重新填写 token"，控制台 401 为预期 |
| 2 进入聊天 | 通过 | `POST /workspace`、`POST /sessions` 均 200 |
| 3 流式回复 | 通过（部分） | 收到"你好"，user / agent 气泡正确；回复较短，未能直接观察逐段增长 |
| 4 停止生成 | 通过 | 停止后显示"（已停止）"；随后发送消息无 409，Run 已结束 |
| 5 刷新后免登录 | 通过 | cookie 保留，直接进入，旧消息清空 |
| 6 新建会话 | 通过 | 消息清空，新会话可正常发送 |

未在浏览器中覆盖：428（需授权）、502（MCP 不可用）、409（忙）。这些由 `errors.test.ts` 的文案映射单测覆盖，端到端行为未验证。

控制台仅有两条错误：`favicon.ico` 404（未配置图标）与未登录时 `/workspace` 的 401（预期）。

## 修订

修订 1（支持 Form，待批准）见 `01-playground-chat-amendment-1.md`。
