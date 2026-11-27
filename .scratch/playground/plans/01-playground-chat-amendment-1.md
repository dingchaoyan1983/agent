# 01 修订 1：支持 Form（待批准）

**所属计划：** `.scratch/playground/plans/01-playground-chat.md`

**原因：** 冒烟时 agent 通过提问工具发起了 `form.created`，playground 忽略了该事件，Run 挂起等待回答，界面只剩空的"回复中"气泡。用户选择完整支持 Form（原 Q3 排除项）。

**修订范围：**

- 新增 Form 的渲染、回答与取消。回答接口为 `POST /sessions/:id/forms/:formId/reply`，取消接口为 `POST /sessions/:id/forms/:formId/cancel`。
- 支持的字段类型与服务端 `src/forms.ts` 一致：`string`（可选 `options`，可选 `custom` 自由文本）、`integer`、`number`、`boolean`、`multiselect`。其它类型只能取消。
- 答案必须覆盖表单的全部字段，不能包含未知字段。服务端会严格校验。
- 表单事件由 `applyEvent` 维护待答列表：`form.created` 添加，`form.replied` / `form.cancelled` 按 `data.id` 移除。
- 表单回答与取消不受 `busy` 限制，因为 Run 在表单待答期间保持打开。文本输入与发送仍按 `busy` 禁用。

**修订后的约束补充：**

- Form 与 Run 的关系：表单待答期间 Run 保持打开，"停止生成"仍可用，停止时待答表单一并清除。
- 表单错误信息直接使用服务端的 `error` 字段（已是中文），不经过 `failureMessage`，因为它的 404 文案是"会话不存在"，不适用于表单。
- 不做 OAuth 跳转，不做 Skill / MCP 管理。

**需要你确认的默认决定：**

- **D1：批次审查中的修复项是否一并纳入。** 我建议纳入以下项，因为 Task 9–11 会重写 `App.tsx` 与 `reply.ts`：
  1. 401 后回到登录界面（Spec 审查的缺口，计划 Task 5 文案要求）。
  2. 流结束但没有终态事件时，气泡标记为"失败"（Standards #4）。
  3. 发送失败时恢复输入框内容（Standards #5）。
  4. 修正 abort 与终态事件的竞态：只有仍在 streaming 的回复才会改成 interrupted。
  5. `TERMINAL`、`STATUS_LABEL` 的类型清理，去掉强转。
  6. `fail` 更名为 `httpError`。
  7. `event.data?.delta ?? ""` 守卫。
  8. 用 `tsconfig.json` 的 `"types": ["vite/client"]` 替换 `vite-env.d.ts`（Spec 审查建议）。
  9. 记录 Task 1、Task 8 中未写入计划的检查结果。

  不纳入：cookie 的 `encodeURIComponent`（当前 token 形态安全，且需要先核实 Koa 的读取方式）；尾部无 `\n\n` 的 flush（服务端每帧都以 `\n\n` 结尾）。
- **D2：多选字段的自定义输入不做。** 服务端对自定义多选字段接受任意字符串，但界面只渲染复选框。如需支持，请告知。
- **D3：表单提交后，文本输入框保持禁用，直到 Run 结束。** 这与现有的 busy 规则一致。

---

## Task 9：Form 数据模型与回复归约（纯函数，TDD）

**Files:**

- Create: `playground/src/form.test.ts`
- Create: `playground/src/form.ts`
- Modify: `playground/src/reply.test.ts`（整文件替换）
- Modify: `playground/src/reply.ts`（整文件替换）

**Interfaces:**

- Consumes: `StreamEvent`（`./sse.ts`）
- Produces:
  - `type FormField = { key: string; title?: string; description?: string; type: string; options: FormOption[]; custom: boolean }`
  - `type FormOption = { value: string; label?: string; description?: string }`
  - `type Draft = Record<string, unknown>`
  - `type BuildResult = { ok: true; answer: Record<string, unknown> } | { ok: false; problems: string[] }`
  - `SUPPORTED_TYPES: Set<string>`
  - `buildAnswer(fields: FormField[], draft: Draft): BuildResult`
  - `type PendingForm = { id: string; title?: string; fields: FormField[] }`
  - `type Reply = { text: string; status: ReplyStatus; forms: PendingForm[] }`
  - `applyEvent(reply: Reply, event: StreamEvent): Reply`（新增 Form 分支）
  - `finishReply(reply: Reply, status: "interrupted" | "failed"): Reply`
  - `updateLastAgent(messages: Message[], update: (reply: Reply) => Reply): Message[]`（不变）

**Checks:**

- `pnpm vitest run playground/src/form.test.ts playground/src/reply.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写 `buildAnswer` 的失败测试**

`playground/src/form.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { buildAnswer, type FormField } from "./form.ts";

const fields: FormField[] = [
  { key: "q0", title: "文件", type: "string", options: [{ value: "README.md" }], custom: false },
  { key: "q1", type: "string", options: [], custom: true },
  { key: "q2", title: "数量", type: "integer", options: [], custom: false },
  { key: "q3", type: "boolean", options: [], custom: false },
  { key: "q4", type: "multiselect", options: [{ value: "a" }, { value: "b" }], custom: false },
];
const complete = { q0: "README.md", q1: "任意", q2: 3, q3: true, q4: ["a"] };

describe("buildAnswer", () => {
  it("builds an answer that covers every field", () => {
    expect(buildAnswer(fields, complete)).toEqual({ ok: true, answer: complete });
  });

  it("reports every unanswered or invalid field by title", () => {
    expect(buildAnswer(fields, { ...complete, q0: "", q2: 1.5 })).toEqual({
      ok: false,
      problems: ["文件：请填写", "数量：请填写"],
    });
  });

  it("reports fields of unsupported types", () => {
    const external: FormField[] = [{ key: "q0", title: "外部", type: "external", options: [], custom: false }];
    expect(buildAnswer(external, { q0: "x" })).toEqual({ ok: false, problems: ["外部：暂不支持的字段类型 external"] });
  });
});
```

Expected: 测试因 `./form.ts` 不存在而失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/form.test.ts
```

Expected: 失败原因是模块缺失。

- [ ] **Step 3: 写 `form.ts` 的最小实现**

`playground/src/form.ts`：

```ts
export type FormOption = { value: string; label?: string; description?: string };
export type FormField = {
  key: string;
  title?: string;
  description?: string;
  type: string;
  options: FormOption[];
  custom: boolean;
};
export type Draft = Record<string, unknown>;
export type BuildResult = { ok: true; answer: Record<string, unknown> } | { ok: false; problems: string[] };

export const SUPPORTED_TYPES = new Set(["string", "number", "integer", "boolean", "multiselect"]);

export function buildAnswer(fields: FormField[], draft: Draft): BuildResult {
  const answer: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const field of fields) {
    const name = field.title ?? field.key;
    if (!SUPPORTED_TYPES.has(field.type)) {
      problems.push(`${name}：暂不支持的字段类型 ${field.type}`);
      continue;
    }
    const value = draft[field.key];
    const valid =
      field.type === "string"
        ? typeof value === "string" && value.trim() !== ""
        : field.type === "integer"
          ? Number.isInteger(value)
          : field.type === "number"
            ? typeof value === "number" && Number.isFinite(value)
            : field.type === "boolean"
              ? typeof value === "boolean"
              : Array.isArray(value);
    if (!valid) problems.push(`${name}：请填写`);
    answer[field.key] = value;
  }
  return problems.length ? { ok: false, problems } : { ok: true, answer };
}
```

Expected: 文件存在。

- [ ] **Step 4: 运行测试，确认通过**

```bash
pnpm vitest run playground/src/form.test.ts
```

Expected: 3 个用例全部通过。

- [ ] **Step 5: 写回复归约的失败测试（替换整个文件）**

`playground/src/reply.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { applyEvent, finishReply, updateLastAgent, type Message, type Reply } from "./reply.ts";

const streaming: Reply = { text: "", status: "streaming", forms: [] };

describe("applyEvent", () => {
  it("appends text deltas while streaming", () => {
    const once = applyEvent(streaming, { type: "session.text.delta", data: { delta: "你" } });
    const twice = applyEvent(once, { type: "session.text.delta", data: { delta: "好" } });
    expect(twice).toEqual({ text: "你好", status: "streaming", forms: [] });
  });

  it("marks the reply with the terminal event", () => {
    expect(applyEvent(streaming, { type: "session.execution.succeeded" }).status).toBe("succeeded");
    expect(applyEvent(streaming, { type: "session.execution.failed" }).status).toBe("failed");
    expect(applyEvent(streaming, { type: "session.execution.interrupted" }).status).toBe("interrupted");
  });

  it("adds a pending Form on form.created", () => {
    const next = applyEvent(streaming, {
      type: "form.created",
      data: { form: { id: "frm_1", title: "Questions", fields: [] } },
    });
    expect(next.forms).toEqual([{ id: "frm_1", title: "Questions", fields: [] }]);
  });

  it.each(["form.replied", "form.cancelled"])("removes the Form on %s", (type) => {
    const open: Reply = { ...streaming, forms: [{ id: "frm_1", fields: [] }, { id: "frm_2", fields: [] }] };
    expect(applyEvent(open, { type, data: { id: "frm_1", sessionID: "ses_1" } }).forms).toEqual([
      { id: "frm_2", fields: [] },
    ]);
  });

  it("ignores unrelated events", () => {
    expect(applyEvent(streaming, { type: "session.unrelated" })).toBe(streaming);
  });
});

describe("finishReply", () => {
  it("closes a streaming reply and drops its pending Forms", () => {
    const open: Reply = { text: "a", status: "streaming", forms: [{ id: "frm_1", fields: [] }] };
    expect(finishReply(open, "interrupted")).toEqual({ text: "a", status: "interrupted", forms: [] });
  });

  it("keeps a reply that already reached a terminal state", () => {
    const done: Reply = { text: "a", status: "succeeded", forms: [] };
    expect(finishReply(done, "failed")).toBe(done);
  });
});

describe("updateLastAgent", () => {
  it("updates only the trailing agent message", () => {
    const messages: Message[] = [
      { role: "user", text: "hi" },
      { role: "agent", reply: streaming },
    ];
    const next = updateLastAgent(messages, (r) => ({ ...r, text: "x" }));
    expect(next[1]).toEqual({ role: "agent", reply: { text: "x", status: "streaming", forms: [] } });
    expect(next[0]).toBe(messages[0]);
  });

  it("leaves the list unchanged when the last message is from the user", () => {
    const messages: Message[] = [{ role: "user", text: "hi" }];
    expect(updateLastAgent(messages, (r) => r)).toBe(messages);
  });
});
```

Expected: 新增的 Form 与 `finishReply` 用例因未实现而失败（红）。

- [ ] **Step 6: 写 `reply.ts` 的最小实现（替换整个文件）**

`playground/src/reply.ts`：

```ts
import type { FormField } from "./form.ts";
import type { StreamEvent } from "./sse.ts";

export type ReplyStatus = "streaming" | "succeeded" | "failed" | "interrupted";
export type PendingForm = { id: string; title?: string; fields: FormField[] };
export type Reply = { text: string; status: ReplyStatus; forms: PendingForm[] };
export type Message = { role: "user"; text: string } | { role: "agent"; reply: Reply };

const TERMINAL: Record<string, ReplyStatus> = {
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
  "session.execution.interrupted": "interrupted",
};

export function applyEvent(reply: Reply, event: StreamEvent): Reply {
  if (event.type === "session.text.delta") return { ...reply, text: reply.text + (event.data?.delta ?? "") };
  if (event.type === "form.created") {
    const { id, title, fields } = event.data.form;
    return { ...reply, forms: [...reply.forms, { id, title, fields }] };
  }
  if (event.type === "form.replied" || event.type === "form.cancelled") {
    return { ...reply, forms: reply.forms.filter((f) => f.id !== event.data.id) };
  }
  const status = TERMINAL[event.type];
  return status ? { ...reply, status } : reply;
}

export function finishReply(reply: Reply, status: "interrupted" | "failed"): Reply {
  return reply.status === "streaming" ? { ...reply, status, forms: [] } : reply;
}

export function updateLastAgent(messages: Message[], update: (reply: Reply) => Reply): Message[] {
  const last = messages.length - 1;
  const message = messages[last];
  if (message?.role !== "agent") return messages;
  return [...messages.slice(0, last), { role: "agent", reply: update(message.reply) }];
}
```

Expected: `pnpm vitest run playground/src/reply.test.ts` 全部通过。

- [ ] **Step 7: 运行全部纯函数测试与类型检查**

```bash
pnpm vitest run playground/src/form.test.ts playground/src/reply.test.ts playground/src/sse.test.ts playground/src/errors.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 全部通过。

> 浏览器验证：纯函数，单元测试已覆盖，跳过。

---

## Task 10：API 与错误类型（TDD）

**Files:**

- Modify: `playground/src/api.ts`（整文件替换）
- Modify: `playground/src/api.test.ts`（整文件替换）

**Interfaces:**

- Consumes: `parseSse`、`StreamEvent`（`./sse.ts`）；`failureMessage`、`FailureBody`（`./errors.ts`）
- Produces:
  - `class HttpError extends Error { readonly status: number }`
  - `setAdminToken(token: string): void`
  - `provisionWorkspace(): Promise<void>`
  - `createSession(): Promise<string>`
  - `sendMessage(sessionId: string, text: string, signal: AbortSignal, onEvent: (event: StreamEvent) => void): Promise<void>`
  - `readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: StreamEvent) => void): Promise<void>`
  - `replyForm(sessionId: string, formId: string, answer: Record<string, unknown>): Promise<void>`
  - `cancelForm(sessionId: string, formId: string): Promise<void>`

**Checks:**

- `pnpm vitest run playground/src/api.test.ts`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写失败的测试（替换整个文件）**

`playground/src/api.test.ts`：

```ts
import { afterEach, describe, it, expect, vi } from "vitest";
import { cancelForm, readEvents, replyForm } from "./api.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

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

describe("replyForm", () => {
  it("posts the answer to the Form reply endpoint", async () => {
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response(null, { status: 204 });
    });

    await replyForm("ses_1", "frm_1", { q0: "a" });
    expect(calls).toEqual([{ url: "/sessions/ses_1/forms/frm_1/reply", body: '{"answer":{"q0":"a"}}' }]);
  });

  it("surfaces the gateway error text for a rejected answer", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "答案不符合表单定义" }, { status: 400 }));
    await expect(replyForm("ses_1", "frm_1", {})).rejects.toThrow("答案不符合表单定义");
  });
});

describe("cancelForm", () => {
  it("posts to the Form cancel endpoint", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return new Response(null, { status: 204 });
    });

    await cancelForm("ses_1", "frm_1");
    expect(calls).toEqual(["/sessions/ses_1/forms/frm_1/cancel"]);
  });
});
```

Expected: `replyForm`、`cancelForm` 尚不存在，测试失败（红）。

- [ ] **Step 2: 运行测试，确认失败**

```bash
pnpm vitest run playground/src/api.test.ts
```

Expected: 失败原因是 `replyForm` / `cancelForm` 未导出。

- [ ] **Step 3: 写实现（替换整个文件）**

`playground/src/api.ts`：

```ts
import { failureMessage, type FailureBody } from "./errors.ts";
import { parseSse, type StreamEvent } from "./sse.ts";

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function httpError(res: Response): Promise<HttpError> {
  const body: FailureBody = await res.json().catch(() => ({}));
  return new HttpError(res.status, failureMessage(res.status, body));
}

async function formError(res: Response): Promise<HttpError> {
  const body: FailureBody = await res.json().catch(() => ({}));
  return new HttpError(res.status, body.error ?? `请求失败（${res.status}）`);
}

export function setAdminToken(token: string) {
  document.cookie = `admin-token=${token}; path=/`;
}

export async function provisionWorkspace(): Promise<void> {
  const res = await fetch("/workspace", { method: "POST" });
  if (!res.ok) throw await httpError(res);
}

export async function createSession(): Promise<string> {
  const res = await fetch("/sessions", { method: "POST" });
  if (!res.ok) throw await httpError(res);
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
  if (!res.ok) throw await httpError(res);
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

export async function replyForm(sessionId: string, formId: string, answer: Record<string, unknown>): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/forms/${formId}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer }),
  });
  if (!res.ok) throw await formError(res);
}

export async function cancelForm(sessionId: string, formId: string): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/forms/${formId}/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw await formError(res);
}
```

Expected: `fail` 已更名为 `httpError`；401 可通过 `HttpError.status` 识别。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run playground/src/api.test.ts
pnpm --filter bv-agent-playground typecheck
```

Expected: 全部通过。

> 浏览器验证：fetch 包装的行为在 Task 13 的冒烟中验证，本任务跳过。

---

## Task 11：表单界面与聊天界面

**Files:**

- Create: `playground/src/FormCard.tsx`
- Modify: `playground/src/App.tsx`（整文件替换）
- Modify: `playground/src/styles.css`（追加）

**Interfaces:**

- Consumes:
  - `replyForm`、`cancelForm`、`HttpError`、`setAdminToken`、`provisionWorkspace`、`createSession`、`sendMessage`（`./api.ts`）
  - `buildAnswer`、`SUPPORTED_TYPES`、`Draft`、`FormField`（`./form.ts`）
  - `applyEvent`、`finishReply`、`updateLastAgent`、`Message`、`PendingForm`、`ReplyStatus`（`./reply.ts`）
- Produces: `FormCard({ form, sessionId, onDone }: { form: PendingForm; sessionId: string; onDone: (formId: string) => void })`

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- `pnpm --filter bv-agent-playground build`

- [ ] **Step 1: 写 `FormCard`**

`playground/src/FormCard.tsx`：

```tsx
import { useState } from "react";
import { cancelForm, replyForm } from "./api.ts";
import { buildAnswer, SUPPORTED_TYPES, type Draft, type FormField } from "./form.ts";
import type { PendingForm } from "./reply.ts";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function FormCard({
  form,
  sessionId,
  onDone,
}: {
  form: PendingForm;
  sessionId: string;
  onDone: (formId: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answerable = form.fields.every((f) => SUPPORTED_TYPES.has(f.type));

  const set = (key: string, value: unknown) => setDraft((d) => ({ ...d, [key]: value }));

  const submit = async () => {
    const built = buildAnswer(form.fields, draft);
    if (!built.ok) {
      setError(built.problems.join("；"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await replyForm(sessionId, form.id, built.answer);
      onDone(form.id);
    } catch (err) {
      setError(errorText(err));
      setPending(false);
    }
  };

  const cancel = async () => {
    setPending(true);
    setError(null);
    try {
      await cancelForm(sessionId, form.id);
      onDone(form.id);
    } catch (err) {
      setError(errorText(err));
      setPending(false);
    }
  };

  return (
    <fieldset className="form-card">
      <legend>{form.title ?? "agent 的问题"}</legend>
      {form.fields.map((field) => (
        <FieldInput
          key={field.key}
          formId={form.id}
          field={field}
          value={draft[field.key]}
          onChange={(v) => set(field.key, v)}
        />
      ))}
      {!answerable && <p>此表单包含暂不支持的字段，只能取消。</p>}
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        <button onClick={submit} disabled={pending || !answerable}>
          提交回答
        </button>
        <button onClick={cancel} disabled={pending}>
          取消表单
        </button>
      </div>
    </fieldset>
  );
}

function FieldInput({
  formId,
  field,
  value,
  onChange,
}: {
  formId: string;
  field: FormField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const name = `${formId}-${field.key}`;
  const header = (
    <>
      <div>{field.title ?? field.key}</div>
      {field.description && <small>{field.description}</small>}
    </>
  );

  if (!SUPPORTED_TYPES.has(field.type)) {
    return (
      <div className="form-field">
        {header}
        <p>暂不支持的类型：{field.type}</p>
      </div>
    );
  }

  switch (field.type) {
    case "boolean":
      return (
        <div className="form-field">
          {header}
          <label>
            <input type="radio" name={name} checked={value === true} onChange={() => onChange(true)} /> 是
          </label>
          <label>
            <input type="radio" name={name} checked={value === false} onChange={() => onChange(false)} /> 否
          </label>
        </div>
      );
    case "integer":
    case "number":
      return (
        <div className="form-field">
          {header}
          <input
            type="number"
            step={field.type === "integer" ? 1 : "any"}
            value={typeof value === "number" ? value : ""}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </div>
      );
    case "multiselect": {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="form-field">
          {header}
          {field.options.map((o) => (
            <label key={o.value}>
              <input
                type="checkbox"
                checked={selected.includes(o.value)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...selected, o.value] : selected.filter((v) => v !== o.value))
                }
              />{" "}
              {o.label ?? o.value}
            </label>
          ))}
        </div>
      );
    }
    default: {
      const isOption = (v: unknown) => field.options.some((o) => o.value === v);
      return (
        <div className="form-field">
          {header}
          {field.options.map((o) => (
            <label key={o.value}>
              <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />{" "}
              {o.label ?? o.value}
              {o.description && <small> {o.description}</small>}
            </label>
          ))}
          {(field.custom || field.options.length === 0) && (
            <input
              type="text"
              placeholder={field.options.length ? "其他（自定义）" : "请输入"}
              value={typeof value === "string" && !isOption(value) ? value : ""}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </div>
      );
    }
  }
}
```

Expected: 选项单选与自定义文本共用同一个 draft 字段，后输入的覆盖先前的值，这是有意的简化。

- [ ] **Step 2: 替换 `App.tsx`（整文件）**

`playground/src/App.tsx`：

```tsx
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createSession, HttpError, provisionWorkspace, sendMessage, setAdminToken } from "./api.ts";
import { FormCard } from "./FormCard.tsx";
import { applyEvent, finishReply, updateLastAgent, type Message, type ReplyStatus } from "./reply.ts";

const STATUS_LABEL: Partial<Record<ReplyStatus, string>> = { failed: "失败", interrupted: "已停止" };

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

  const showError = (err: unknown) => {
    setError(errorText(err));
    if (err instanceof HttpError && err.status === 401) setReady(false);
  };

  const bootstrap = async () => {
    try {
      await provisionWorkspace();
      setSessionId(await createSession());
      setMessages([]);
      setReady(true);
    } catch (err) {
      showError(err);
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
      showError(err);
    }
  };

  const removeForm = (formId: string) =>
    setMessages((m) => updateLastAgent(m, (r) => ({ ...r, forms: r.forms.filter((f) => f.id !== formId) })));

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || !sessionId || busy) return;
    const controller = new AbortController();
    abort.current = controller;
    setInput("");
    setError(null);
    setBusy(true);
    setMessages((m) => [
      ...m,
      { role: "user", text },
      { role: "agent", reply: { text: "", status: "streaming", forms: [] } },
    ]);
    try {
      await sendMessage(sessionId, text, controller.signal, (event) =>
        setMessages((m) => updateLastAgent(m, (r) => applyEvent(r, event))),
      );
      setMessages((m) => updateLastAgent(m, (r) => finishReply(r, "failed")));
    } catch (err) {
      const stopped = controller.signal.aborted;
      if (!stopped) {
        showError(err);
        setInput(text);
      }
      setMessages((m) => updateLastAgent(m, (r) => finishReply(r, stopped ? "interrupted" : "failed")));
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
              {STATUS_LABEL[m.reply.status] && <em>（{STATUS_LABEL[m.reply.status]}）</em>}
              {m.reply.forms.map((f) => (
                <FormCard key={f.id} form={f} sessionId={sessionId ?? ""} onDone={removeForm} />
              ))}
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

Expected: 401 时回到登录界面；发送失败时输入框恢复原文；流结束但无终态时气泡标记为"失败"；停止时待答表单一并清除。

- [ ] **Step 3: 追加样式**

在 `playground/src/styles.css` 末尾追加：

```css
.form-card {
  margin: 8px 0;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 8px 0;
}

.form-actions {
  display: flex;
  gap: 8px;
}
```

Expected: 表单卡片不在 `<form>` 元素内，因此 `form input { flex: 1 }` 不会影响它。

- [ ] **Step 4: 类型检查与构建**

```bash
pnpm --filter bv-agent-playground typecheck
pnpm --filter bv-agent-playground build
```

Expected: 两条命令都通过。

> 浏览器验证：UI 与前后端联调，在 Task 13 的冒烟中验证。

---

## Task 12：类型配置收尾

**Files:**

- Modify: `playground/tsconfig.json`
- Delete: `playground/src/vite-env.d.ts`

**Interfaces:**

- Consumes: 无
- Produces: `tsconfig` 通过 `"types": ["vite/client"]` 提供 CSS 等模块声明

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- `pnpm --filter bv-agent-playground build`

- [ ] **Step 1: 修改 `playground/tsconfig.json`**

在 `compilerOptions` 中加入 `"types": ["vite/client"]`，结果为：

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
    "skipLibCheck": true,
    "types": ["vite/client"]
  },
  "include": ["src"]
}
```

- [ ] **Step 2: 删除 `vite-env.d.ts`**

删除 `playground/src/vite-env.d.ts`。

Expected: typecheck 与 build 仍然通过。若 vitest 测试中出现全局类型错误，说明 `types` 限制过严，应回退到 `vite-env.d.ts` 并在计划中记录原因。

---

## Task 13：全量检查、表单冒烟与记录

**Files:**

- Modify: `.scratch/playground/plans/01-playground-chat.md`（追加"修订 1 冒烟记录"）

**Interfaces:**

- Consumes: Task 9–12 的全部产物
- Produces: 通过的全量检查与冒烟记录

**Checks:**

- `pnpm typecheck`
- `pnpm --filter bv-agent-playground typecheck`
- `pnpm --filter bv-agent-playground build`
- `pnpm test`
- `git diff --check`

- [ ] **Step 1: 运行全部自动检查**

```bash
pnpm typecheck
pnpm --filter bv-agent-playground typecheck
pnpm --filter bv-agent-playground build
pnpm test
git diff --check
```

Expected: 全部通过。E2E 默认跳过。

- [ ] **Step 2: 确认没有越界改动**

```bash
git diff --stat -- src test scripts Dockerfile
```

Expected: 无输出。

- [ ] **Step 3: 启动网关与 playground**

网关与假 `/me` 的启动方式与之前相同。playground 使用 `npx --yes pnpm@12.23.0 playground`。

- [ ] **Step 4: 手动冒烟（浏览器）**

1. 发送"请使用提问工具向我提问：项目形态、功能范围、技术选项，每个问题给出选项。"
   Expected: agent 气泡下出现表单卡片，三个问题的标题、选项与说明都可见；输入框仍禁用，"停止生成"可用。
2. 不填写直接点"提交回答"。
   Expected: 显示"…：请填写"的错误，表单仍在。
3. 填写全部字段后点"提交回答"。
   Expected: 表单卡片消失；agent 继续输出文本；最终无"（失败）"标签；输入框恢复。
4. 再发送一次会触发表单的请求，然后点"取消表单"。
   Expected: 表单卡片消失；Run 结束或继续输出，之后可以正常发送下一条消息（无 409）。
5. 在表单待答期间点"停止生成"。
   Expected: 表单卡片消失；回复末尾显示"（已停止）"。
6. 在浏览器中清除 `admin-token` cookie（开发者工具），然后点"新建会话"。
   Expected: 回到登录界面，显示"未登录或 admin-token 无效，请重新填写 token"。
7. 发送一条较长的请求，并在回复过程中观察文本是否逐段增长（可用 DOM 观察器记录 `.agent` 文本长度的变化）。
   Expected: 文本长度出现多次递增，结束时显示完整内容。这补上了修订前缺失的流式证据。

把结果写入本修订文件末尾，格式与主计划的"手动冒烟记录"相同。

---

## 修订 1 的设计决策映射

| 决策 | 落地位置 |
| ---- | ---- |
| Form 渲染、回答、取消（修订原 Q3） | Task 9（数据模型）、Task 10（接口）、Task 11（界面） |
| Form 事件由归约维护 | Task 9 `applyEvent` / `finishReply` |
| 批次审查修复项 D1 | Task 9（`finishReply`、`event.data?.delta` 守卫）、Task 10（`httpError` 更名、`HttpError`）、Task 11（401、输入恢复、无终态、竞态、`STATUS_LABEL` 类型）、Task 12（tsconfig） |
| 多选自定义输入（D2） | 不实现，界面只渲染复选框 |
| 提交期间输入框禁用（D3） | Task 11 `App.tsx` 保持 `disabled={busy}` |

## 修订 1 的假设与未决问题

- **假设 4：** 冒烟需要 agent 能使用提问工具发起 Form。若模型不发起表单，步骤 1 无法验证，需要换一个提示词。
- **假设 5：** 表单字段的 `title`、`description`、`options[].label`、`options[].description` 来自服务端事件（已在用户粘贴的事件中确认）。
- **未决问题：** D1、D2、D3 需要你确认。

---

## 修订 1 冒烟记录（执行后）

执行环境：网关使用假 `/me` 服务，`admin-token` 为任意非空字符串；模型调用可正常返回。

| 步骤 | 结果 | 备注 |
| ---- | ---- | ---- |
| 1 表单渲染 | 通过 | 三个问题的标题、选项、说明可见；表单期间输入框禁用，"停止生成"可用 |
| 2 空提交校验 | 通过 | 提示"项目形态：请填写；功能范围：请填写；技术选项：请填写"，表单保持打开 |
| 3 填写并提交 | 通过 | 表单卡片消失，agent 继续输出，无"（失败）"标签 |
| 4 取消表单 | 通过 | 表单消失，回复末尾显示"（已停止）"（服务端在取消后发出 `session.execution.interrupted`）；随后发送消息正常，无 409 |
| 5 待答期间停止 | 通过 | 表单消失，显示"（已停止）"，输入框恢复 |
| 6 401 回到登录 | 通过 | 清除 cookie 后新建会话，回到登录界面并显示 401 提示；重新输入 token 可恢复 |
| 7 流式逐段增长 | 未能验证 | 网关 SSE 实测：整段回复只有 1 个 `session.text.delta` 事件（约 5.9 KB，约 5 秒时一次到达），上游没有逐 token 输出。playground 的增量处理逻辑由单测覆盖，但界面上无法观察到逐段增长 |

**观察到的异常（未复现）：** 第一次表单出现时，快照显示两个选项已被选中，而我尚未点击任何选项，且 React 的 `checked` 状态也为真。刷新页面并重新发起表单后，未再出现此情况，表单出现时没有任何选中项，之后手动点选的结果也正确。原因未确定，需要在后续冒烟中留意。

**结论：** 功能项 1–6 通过。第 7 项取决于上游是否支持流式输出，不是 playground 的问题。

---

## 修订 1 执行结束

## 执行记录

**Task 1 Step 1（workspace 登记）：** `pnpm ls -r --depth -1` 同时列出 `bv-agent@0.1.0`（根）与 `bv-agent-playground@0.1.0`，假设 3 成立。

**Task 8 Step 1（第一批次自动检查）：** 根 `typecheck` 通过；playground `typecheck` 通过；playground `build` 通过；`pnpm test` 为 17 个文件通过、4 个 E2E 跳过，110 个用例通过、7 个跳过。

**审查修复（按推荐）：**

| 项 | 结果 | 验证 |
| ---- | ---- | ---- |
| c1 自定义文本与选项冲突 | 文本框改为本地状态，不再被选项值清空。冒烟中输入 `Z` 再按 `Y` 得到 `ZY` | 冒烟 |
| c2 / Spec-1 表单 401 不回登录 | `formError` 对 401 使用统一登录提示；卡片错误上抛给 `App.showError` | 单测 + 冒烟 |
| c3 发送失败可能重复发送 | 只有 `HttpError`（请求被拒绝）才恢复输入框文本 | 代码审查（界面逻辑，未单独冒烟） |
| c4 畸形帧导致界面卸载 | `applyEvent` 对 `form`、`data.id` 做守卫 | 单测 |
| Std-3 `TERMINAL` 类型 | 改为 `Partial<Record<string, ReplyStatus>>` | typecheck |
| Spec-3 检查结果未记录 | 本节补记 | — |
| 决定 1 多选空答案 | 多选至少选一项，空数组视为未填写 | 单测 + 冒烟（"功能范围：请填写"） |
| 决定 2 字符串校验比服务端严格 | **有意保留**：空串在客户端视为未填写，服务端允许空串的情况不影响正常使用 | — |
| 决定 3 流式逐段增长 | **接受为上游限制**：网关对整段回复只发出 1 个 delta，无法在界面验证逐段增长。playground 的增量逻辑由单测覆盖 | SSE 实测 |
| 决定 4 预选中异常 | **接受**：重启 dev server 后的冒烟中未复现，表单出现时无选中项；原因未确定，后续冒烟留意 | 冒烟 |

**冒烟中额外发现并修复的缺陷：**

- **表单 401 后 `busy` 残留**：表单回答返回 401 时，原发送的 SSE 流仍然打开（服务端 Run 等待表单），`App` 只切换到登录界面，`busy` 没有清除，重新登录后输入框与"新建会话"仍被禁用。修复：`showError` 在 401 时先中止进行中的发送。验证：401 → 重新登录 → 输入框与"新建会话"恢复可用，并完成一次表单成功提交。

**开发环境说明（非代码缺陷）：** 热更新多次修改 `App.tsx` 与 `FormCard.tsx` 后，浏览器中的组件实例出现新旧 props 不一致（`onError is not a function`）。重启 Vite 后消除。磁盘上的代码始终正确。

**最终自动检查（修复后）：**

- 根 `typecheck`：通过
- playground `typecheck`、`build`：通过
- playground 单测：5 个文件、28 个用例通过（修复前 24 个，新增 4 个）
- `pnpm test`：18 个文件通过、4 个 E2E 跳过；125 个用例通过、7 个跳过
- `git diff --check`：通过；`src/`、`test/`、`scripts/`、`Dockerfile` 无改动

**累计偏差（需在最终报告中列出）：**

1. pnpm 通过 `npx pnpm@12.23.0` 执行（`node_modules` 由该版本安装）。
2. Task 9 Step 7 提前修改 `App.tsx` 一行（`forms: []`），让中间任务的 typecheck 通过。
3. `vite-env.d.ts` 替换为 `tsconfig` 的 `types: ["vite/client"]`（修订 Task 12）。
4. 冒烟使用假 `/me` 服务和临时环境变量，`admin-token` 为任意非空字符串。
5. 上游不逐 token 流式输出，逐段增长无法验证。
6. `CONTEXT.md` 在本次工作开始前已修改，不属于本批次，提交时排除。

---

## 修订 1 执行结束

代码改动、自动检查与冒烟记录已完成。下一步是最终批次汇总与你的批准，之后提交。
