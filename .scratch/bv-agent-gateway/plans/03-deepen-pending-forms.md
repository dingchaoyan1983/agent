# 03: 深化待答 Form

**Goal:** 把待答 Form 的登记、清理、归属校验、答案校验、回复与取消收进 `forms.ts` 的一个模块 `createForms`，事件泵不再认识 Form 事件，路由不再依赖 `sessions` 回复表单。

**Architecture:** `createForms({ host })` 返回 `{ observe, clear, reply, cancel }`。泵对本 Session 的每个事件调用 `observe(event, { userId, sessionId })`，Run 结束时调用 `clear(sessionId)`。`reply`/`cancel` 返回 `FormResult`（`ok` / `not-found` / `invalid-answer` / `conflict`），路由映射为 204/404/400/409。`host.session.form` 的未公开接口强转收进模块内部。`server.ts` 创建一个 `forms`，同时注入 `createSessions` 与 `createApp`。`createSessions` 对外只剩 `create`、`send`。

**Tech Stack:** TypeScript、Koa、zod、Vitest（`pnpm`）。

**Spec:** 对话中 grilling 两轮共 11 项决定；评审报告候选 2。

**Ticket:** 无独立 ticket。

**Global Constraints:**

- 术语用 `CONTEXT.md`：Run、Form、待答 Form（已写入）。
- 两条 HTTP 路由的路径、状态码、错误文案、204 无正文保持不变：404 `表单不存在或已结束`、400 `答案不符合表单定义`、409 `表单已失效或已被处理`。
- 检查顺序保持：归属（404）→ 答案校验（400）→ SDK 调用（失败 409）。
- 范围只限 Form 生命周期；`send`/`SendResult`、MCP 接入、SSE、`oauth.ts`、`workspace.ts`、`store.ts` 不动；不改 `package.json`、`pnpm-lock.yaml`。
- `validateAnswer` 保持导出，其 8 个现有测试不动。
- SDK 报错时仍用 `console.error("form reply failed:", err)` / `console.error("form cancel failed:", err)` 记录。
- 取消不带 `message` 时，原样把 `message: undefined` 传给 SDK，不在应用层处理。
- `host.session.form` 为未公开接口，SDK 升级后需重跑 E2E。

**Precondition:** 批次 02 已提交（含内部 `stream` 改名 `startRun`、`running` 改名、`not-found` 用例补"未 prompt"断言），且 `effect` 依赖已处理。本计划以此为基线。下文用 `startRun` 指代泵所在的内部函数；若实际名字仍为 `stream`，以实际名字为准，不影响改动内容。由 `executing-plans` 开始前确认。

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E：`$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'; pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts`

---

## Task 1: 在 forms.ts 新增 `createForms`（与旧内容并存）

**Files:**

- Modify: `src/forms.ts`（追加类型与 `createForms`，旧的 `FormError`、`formApi` 暂时保留）
- Test: `src/forms.test.ts`

**Interfaces:**

- Consumes: `Host` from `src/host.ts`；`validateAnswer`、`FormField`、`FormApi`（同文件）
- Produces:
  ```ts
  export type FormResult =
    | { kind: "ok" }
    | { kind: "not-found" }
    | { kind: "invalid-answer" }
    | { kind: "conflict" };
  export type Forms = ReturnType<typeof createForms>;
  createForms(deps: { host: Host }): {
    observe(event: any, run: { userId: string; sessionId: string }): void;
    clear(sessionId: string): void;
    reply(userId: string, sessionId: string, formId: string, answer: unknown): Promise<FormResult>;
    cancel(userId: string, sessionId: string, formId: string, message?: string): Promise<FormResult>;
  }
  ```

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/forms.test.ts`

- [ ] **Step 1: 写失败的行为测试**

`src/forms.test.ts` 第 2 行导入改为：

```ts
import { createForms, validateAnswer } from "./forms.ts";
```

文件末尾追加：

```ts
const run = { userId: "alice", sessionId: "ses_1" };

const formCreated = (id = "frm_1") => ({
  type: "form.created",
  data: {
    form: {
      id,
      sessionID: "ses_1",
      fields: [{ key: "q0", type: "string", options: [{ value: "README.md" }], custom: false }],
    },
  },
});

const setup = (form: Partial<{ reply: (i: unknown) => Promise<void>; cancel: (i: unknown) => Promise<void> }> = {}) => {
  const log = { replies: [] as unknown[], cancels: [] as unknown[] };
  const host = {
    session: {
      form: {
        reply: async (input: unknown) => void log.replies.push(input),
        cancel: async (input: unknown) => void log.cancels.push(input),
        ...form,
      },
    },
  };
  return { log, forms: createForms({ host: host as any }) };
};

describe("createForms", () => {
  it("replies to a pending Form and forwards the validated answer to the SDK", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(log.replies).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
  });

  it("cancels a pending Form with a message", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.cancel("alice", "ses_1", "frm_1", "不需要了")).toEqual({ kind: "ok" });
    expect(log.cancels).toEqual([{ sessionID: "ses_1", formID: "frm_1", message: "不需要了" }]);
  });

  it("forwards a cancel without a message unchanged", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    await forms.cancel("alice", "ses_1", "frm_1");
    expect(log.cancels).toStrictEqual([{ sessionID: "ses_1", formID: "frm_1", message: undefined }]);
  });

  it("rejects an answer that does not match the Form, without calling the SDK", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "other.md" })).toEqual({ kind: "invalid-answer" });
    expect(log.replies).toEqual([]);
  });

  it("returns not-found for another user, another session or an unknown Form", async () => {
    const { log, forms } = setup();
    forms.observe(formCreated(), run);
    expect(await forms.reply("bob", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.reply("alice", "ses_2", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.reply("alice", "ses_1", "frm_x", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect(await forms.cancel("bob", "ses_1", "frm_1")).toEqual({ kind: "not-found" });
    expect(log.replies).toEqual([]);
    expect(log.cancels).toEqual([]);
  });

  it.each(["form.replied", "form.cancelled"])("forgets a Form once the SDK reports %s", async (type) => {
    const { forms } = setup();
    forms.observe(formCreated(), run);
    forms.observe({ type, data: { id: "frm_1", sessionID: "ses_1" } }, run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
  });

  it("clear forgets only that Session's Forms", async () => {
    const { forms } = setup();
    forms.observe(formCreated("frm_1"), run);
    forms.observe(formCreated("frm_2"), { userId: "alice", sessionId: "ses_2" });
    forms.clear("ses_1");
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
    expect((await forms.reply("alice", "ses_2", "frm_2", { q0: "README.md" })).kind).toBe("ok");
  });

  it("ignores events that are not about Forms", () => {
    const { forms } = setup();
    expect(() => forms.observe({ type: "session.text.delta", data: { sessionID: "ses_1", delta: "a" } }, run)).not.toThrow();
  });

  it("maps an SDK failure to conflict for both reply and cancel", async () => {
    const boom = async () => {
      throw new Error("form already answered");
    };
    const { forms } = setup({ reply: boom, cancel: boom });
    forms.observe(formCreated(), run);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "conflict" });
    expect(await forms.cancel("alice", "ses_1", "frm_1")).toEqual({ kind: "conflict" });
  });
});
```

Expected: 文件因 `createForms` 未导出而失败。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/forms.test.ts
```

Expected: 新增 `createForms` 用例红灯（`createForms is not a function`），原有 8 个 `validateAnswer` 用例通过。

- [ ] **Step 3: 实现 `createForms`**

在 `src/forms.ts` 末尾追加：

```ts
export type FormResult =
  | { kind: "ok" }
  | { kind: "not-found" }
  | { kind: "invalid-answer" }
  | { kind: "conflict" };

type Run = { userId: string; sessionId: string };

export function createForms(deps: { host: Host }) {
  const pending = new Map<string, Run & { fields: FormField[] }>();
  const sdk = () => (deps.host as unknown as { session: { form: FormApi } }).session.form;

  const owned = (userId: string, sessionId: string, formId: string) => {
    const entry = pending.get(formId);
    return entry && entry.sessionId === sessionId && entry.userId === userId ? entry : undefined;
  };

  return {
    observe(event: any, run: Run): void {
      if (event.type === "form.created") {
        pending.set(event.data.form.id, { ...run, fields: event.data.form.fields });
      } else if (event.type === "form.replied" || event.type === "form.cancelled") {
        pending.delete(event.data.id);
      }
    },

    clear(sessionId: string): void {
      for (const [id, entry] of pending) if (entry.sessionId === sessionId) pending.delete(id);
    },

    async reply(userId: string, sessionId: string, formId: string, answer: unknown): Promise<FormResult> {
      const entry = owned(userId, sessionId, formId);
      if (!entry) return { kind: "not-found" };
      const parsed = validateAnswer(entry.fields, answer);
      if (!parsed.success) return { kind: "invalid-answer" };
      try {
        await sdk().reply({ sessionID: sessionId, formID: formId, answer: parsed.data });
        return { kind: "ok" };
      } catch (err) {
        console.error("form reply failed:", err);
        return { kind: "conflict" };
      }
    },

    async cancel(userId: string, sessionId: string, formId: string, message?: string): Promise<FormResult> {
      if (!owned(userId, sessionId, formId)) return { kind: "not-found" };
      try {
        await sdk().cancel({ sessionID: sessionId, formID: formId, message });
        return { kind: "ok" };
      } catch (err) {
        console.error("form cancel failed:", err);
        return { kind: "conflict" };
      }
    },
  };
}

export type Forms = ReturnType<typeof createForms>;
```

Expected: 新增用例转绿。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm vitest run src/forms.test.ts
pnpm typecheck
```

Expected: 两者通过。

---

## Task 2: sessions、路由、装配改用 `forms`

**Files:**

- Modify: `src/sessions.ts`（删除 `forms` Map、`pendingForm`、`replyForm`、`cancelForm`；泵改用 `observe`/`clear`；`createSessions` 增加 `forms` 依赖）
- Modify: `src/app.ts`（依赖与两条表单路由）
- Modify: `src/server.ts`
- Modify: `test/helpers/e2e-app.ts`
- Modify: `.scratch/raw-sse-e2e.ts`、`.scratch/sse-http-e2e.ts`（spike 脚本不在 tsconfig 内，仅保持可运行）
- Test: `src/sessions.test.ts`、`src/app.test.ts`

**Interfaces:**

- Consumes: `createForms`、`Forms`、`FormResult` from Task 1
- Produces:
  - `createSessions(deps: { host; store; oauth; forms: Pick<Forms, "observe" | "clear">; model; directoryOf })` 返回 `{ create, send }`
  - `createApp(deps)` 的 `deps` 新增 `forms: Pick<Forms, "reply" | "cancel">`，`deps.sessions` 为 `{ create; send }`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts src/app.test.ts src/forms.test.ts`

- [ ] **Step 1: 改写 app 测试（先红）**

`src/app.test.ts`：

1. 删除 `import { FormError } from "./forms.ts";`，改为 `import type { FormResult } from "./forms.ts";`。
2. `sessionsStub` 中删除 `replyForm`、`cancelForm` 两行；在其后加：

```ts
const formsStub = (over: Record<string, unknown> = {}) => ({
  reply: async (): Promise<FormResult> => ({ kind: "ok" }),
  cancel: async (): Promise<FormResult> => ({ kind: "ok" }),
  ...over,
});
```

3. `deps` 中 `sessions: sessionsStub(),` 下一行加 `forms: formsStub(),`。
4. 表单相关的 5 个用例整体替换为：

```ts
  it("forwards a Form reply to the forms module and returns 204", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ reply: async (...args: unknown[]) => (calls.push(args), { kind: "ok" }) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/reply", { answer: { q0: "README.md" } });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1", "frm_1", { q0: "README.md" }]]);
    });
  });

  it("returns 400 for a reply without an answer object, without calling the forms module", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ reply: async (...args: unknown[]) => (calls.push(args), { kind: "ok" }) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/reply", { answer: "x" });
      expect(res.status).toBe(400);
      expect(calls).toEqual([]);
    });
  });

  it.each([
    [{ kind: "not-found" }, 404, { error: "表单不存在或已结束" }],
    [{ kind: "invalid-answer" }, 400, { error: "答案不符合表单定义" }],
    [{ kind: "conflict" }, 409, { error: "表单已失效或已被处理" }],
  ])("maps the Form result %j to status %i for reply and cancel", async (result, status, body) => {
    const forms = formsStub({ reply: async () => result, cancel: async () => result });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      for (const action of ["reply", "cancel"]) {
        const res = await postJson(base, `/sessions/ses_1/forms/frm_1/${action}`, { answer: { q0: "a" } });
        expect(res.status).toBe(status);
        expect(await res.json()).toEqual(body);
      }
    });
  });

  it("forwards a Form cancel with an optional message and returns 204", async () => {
    const calls: unknown[] = [];
    const forms = formsStub({ cancel: async (...args: unknown[]) => (calls.push(args), { kind: "ok" }) });
    await withServer(createApp(deps({ forms } as any)), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/forms/frm_1/cancel", { message: "不需要了" });
      expect(res.status).toBe(204);
      expect(calls).toEqual([["alice", "ses_1", "frm_1", "不需要了"]]);
    });
  });
```

Expected: 新用例因路由仍使用 `deps.sessions.replyForm` 而红灯。

- [ ] **Step 2: 运行并确认红灯**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 表单相关用例失败，其余通过。

- [ ] **Step 3: 改写 `src/app.ts`**

1. 第 2 行起的导入：`import Koa from "koa";` 改为 `import Koa, { type Context } from "koa";`；`import { FormError } from "./forms.ts";` 改为 `import type { Forms, FormResult } from "./forms.ts";`。
2. 在 `FormCancelBody` 之后加：

```ts
const FORM_FAILURES = {
  "not-found": { status: 404, error: "表单不存在或已结束" },
  "invalid-answer": { status: 400, error: "答案不符合表单定义" },
  conflict: { status: 409, error: "表单已失效或已被处理" },
} as const;

const respondForm = (ctx: Context, result: FormResult) => {
  if (result.kind === "ok") {
    ctx.status = 204;
    return;
  }
  const failure = FORM_FAILURES[result.kind];
  ctx.status = failure.status;
  ctx.body = { error: failure.error };
};
```

3. `deps.sessions` 中删除 `replyForm`、`cancelForm` 两行，并在 `sessions` 之后加 `forms: Pick<Forms, "reply" | "cancel">;`。
4. 两条表单路由整体替换为：

```ts
  router.post("/sessions/:id/forms/:formId/reply", auth, async (ctx) => {
    const parsed = FormReplyBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "answer is required" };
      return;
    }
    respondForm(ctx, await deps.forms.reply(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.answer));
  });

  router.post("/sessions/:id/forms/:formId/cancel", auth, async (ctx) => {
    const parsed = FormCancelBody.safeParse(ctx.request.body ?? {});
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "invalid cancel body" };
      return;
    }
    respondForm(ctx, await deps.forms.cancel(ctx.state.userId, ctx.params.id, ctx.params.formId, parsed.data.message));
  });
```

- [ ] **Step 4: 改写 sessions 测试**

`src/sessions.test.ts`：

1. 导入：删除 `import { FormError } from "./forms.ts";`，加 `import { createForms, type Forms } from "./forms.ts";`。
2. `fakeHost` 去掉第三个参数 `form`，`session.form` 内联为：

```ts
    form: {
      reply: async (input: unknown) => void log.replies.push(input),
      cancel: async (input: unknown) => void log.cancels.push(input),
    },
```

3. `makeSessions` 改为（新增 `forms` 覆盖项，默认用同一个 host 创建）：

```ts
const makeSessions = (host: unknown, over: { store?: object; oauth?: object; forms?: Pick<Forms, "observe" | "clear"> } = {}) =>
  createSessions({
    host: host as any,
    store: { ...fakeStore, ...over.store } as any,
    oauth: { ...fakeOAuth, ...over.oauth } as any,
    forms: over.forms ?? createForms({ host: host as any }),
    model: { providerID: "p", id: "m" },
    directoryOf: () => "/ws/alice",
  });
```

4. 删除整个 `describe("pending forms", ...)`（原 7 个用例），替换为 2 个集成用例：

```ts
describe("Forms during a Run", () => {
  it("hands a created Form to the forms module while the Run is open", async () => {
    const ch = channel();
    const log = newLog();
    const host = fakeHost(ch.iterate, log);
    const forms = createForms({ host: host as any });
    const sse = await open(makeSessions(host, { forms }));
    ch.push(formCreated());
    await tick();
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "ok" });
    expect(log.replies).toEqual([{ sessionID: "ses_1", formID: "frm_1", answer: { q0: "README.md" } }]);
    ch.push(done);
    ch.close();
    await collect(sse.body);
  });

  it("clears the Run's Forms when the Run ends", async () => {
    const ch = channel();
    const host = fakeHost(ch.iterate, newLog());
    const forms = createForms({ host: host as any });
    const sse = await open(makeSessions(host, { forms }));
    ch.push(formCreated());
    await tick();
    ch.push(done);
    ch.close();
    await collect(sse.body);
    expect(await forms.reply("alice", "ses_1", "frm_1", { q0: "README.md" })).toEqual({ kind: "not-found" });
  });
});
```

Expected: 此时 `createSessions` 还没有使用 `forms` 依赖，泵仍写旧的内部 Map，所以第一个用例红灯（`reply` 返回 `not-found`）；第二个用例会碰巧通过，它在 Step 5 之后才真正守住"Run 结束即清理"。

- [ ] **Step 5: 改写 `src/sessions.ts`**

1. 导入：`import { FormError, formApi, validateAnswer, type FormField } from "./forms.ts";` 改为 `import type { Forms } from "./forms.ts";`。
2. `createSessions` 的 `deps` 在 `oauth: OAuth;` 之后加：

```ts
  forms: Pick<Forms, "observe" | "clear">;
```

3. 删除 `const forms = new Map<...>();` 与整个 `pendingForm`。
4. 泵里（`startRun` 内）把

```ts
            if (event.type === "form.created") {
              forms.set(event.data.form.id, { sessionId, userId, fields: event.data.form.fields });
            } else if (event.type === "form.replied" || event.type === "form.cancelled") {
              forms.delete(event.data.id);
            }
```

换成：

```ts
            deps.forms.observe(event, { userId, sessionId });
```

5. `finally` 里把

```ts
        for (const [id, entry] of forms) if (entry.sessionId === sessionId) forms.delete(id);
```

换成：

```ts
        deps.forms.clear(sessionId);
```

6. 返回对象中删除 `replyForm` 与 `cancelForm` 两个方法，只剩 `create`、`send`。

- [ ] **Step 6: 更新装配处**

`src/server.ts`：加 `import { createForms } from "./forms.ts";`；在 `const oauth = createOAuth(...)` 之后加 `const forms = createForms({ host });`；`createSessions({ host, store, oauth, forms, model: ... })`；`createApp({ verify: ..., workspaces, oauth, sessions, forms })`。

`test/helpers/e2e-app.ts`：加 `import { createForms } from "../../src/forms.ts";`；`const forms = createForms({ host });` 放在 `createSessions` 之前；`createSessions({ host, store, oauth, forms, model, directoryOf })`；`createApp({ verify, workspaces, oauth, sessions, forms })`。

`.scratch/raw-sse-e2e.ts`、`.scratch/sse-http-e2e.ts`：同样加入 `createForms` 的导入与 `forms` 传参（`createSessions` 以及后者的 `createApp`）。

- [ ] **Step 7: 运行测试与类型检查**

```bash
pnpm vitest run src/sessions.test.ts src/app.test.ts src/forms.test.ts
pnpm typecheck
```

Expected: 全部通过；类型检查证明所有 `createSessions`/`createApp` 的调用点都已更新。

---

## Task 3: 删除遗留、核对术语、完整验证

**Files:**

- Modify: `src/forms.ts`（删除 `FormError`、导出的 `formApi`；`FormApi` 改为非导出）

**Interfaces:**

- Consumes: Task 2 完成后 `FormError`、`formApi` 已无调用者
- Produces: `forms.ts` 对外导出 `FormField`、`validateAnswer`、`FormResult`、`createForms`、`Forms`

**Checks:**

- `pnpm typecheck`
- `pnpm test`
- E2E 命令见顶部 Checks

- [ ] **Step 1: 确认遗留已无引用**

```bash
git grep -nE "FormError|formApi|replyForm|cancelForm|pendingForm" -- src test scripts
```

Expected: 只剩 `src/forms.ts` 内部的定义（`FormError`、`formApi`）；其它文件 0 处。

- [ ] **Step 2: 删除遗留**

`src/forms.ts` 中删除 `export class FormError ... { }` 整段与 `export const formApi = ...` 整段；`export type FormApi = {` 改为 `type FormApi = {`。

- [ ] **Step 3: 全量验证**

```bash
pnpm typecheck
pnpm test
```

Expected: 类型检查通过；单元测试全部通过（`sessions.test.ts` 旧 7 个表单用例迁为 `forms.test.ts` 的 10 个模块用例加 2 个集成用例）；E2E 默认跳过。

- [ ] **Step 4: E2E（真实 OpenCode）**

```powershell
$env:NODE_USE_SYSTEM_CA='1'; $env:E2E='1'; $env:MODEL_PROVIDER='dmxapi'; $env:MODEL_ID='deepseek-v4.1-flash-1017'
pnpm vitest run test/form-flow.e2e.test.ts test/sse-http.e2e.test.ts
```

Expected: `form-flow` 4 个、`sse-http` 1 个用例全部通过，证明 SDK → 事件泵 → `forms.observe` → HTTP 回复/取消 → SDK 整条链路没有回退。

浏览器验证：跳过，本次不涉及前端。
