# 01: 附件支持（agent 网关与 playground）

**Goal:** 用户可以在 playground 随消息上传图片和文本类文件；网关校验后交给 SDK；刷新页面后历史消息仍能看到附件。

**Architecture:** playground 读取文件为 base64，随 `POST /sessions/:id/messages` 的 `attachments` 一起提交。网关用 `src/attachments.ts` 校验（数量、大小、类型、内容），把每个附件转成 `data:` URL，放进 SDK 的 `files` 字段调用 `sdk.sessions.prompt`。历史里的附件通过 `GET /sessions/:id/media/:hash` 取回（先确认会话归属和哈希被该会话引用），playground 在用户消息中渲染图片缩略图或文件名。playground 只保存一份与网关默认值一致的常量，用于提前提示；网关校验为准。

**Tech Stack:** TypeScript、Koa + koa-bodyparser、zod、`@opencode/sdk` 2.4.1、Vitest、React 19 + Vite、Playwright（浏览器验收）。

**Spec:** 本计划的需求来源是本次 grill 会话的确认结果（见下方 Global Constraints），以及 `CONTEXT.md` 中的「附件」术语。

**Ticket:** 无独立 ticket（本地 Markdown 约定，计划保存在 `.scratch/attachments/`）。

**Global Constraints:**

- 附件只随单条用户消息提交，不写入 Workspace。Workspace 文件是另一个概念（见 `CONTEXT.md`）。
- 类型：图片 `image/png`、`image/jpeg`、`image/webp`、`image/gif`；文本类按扩展名白名单，且内容必须是合法 UTF-8。PDF、Office 文档不做。
- 数量与大小：`ATTACHMENT_MAX_MB`（默认 `5`，可小数，最大 `20`）、`ATTACHMENT_MAX_COUNT`（默认 `4`，正整数）。请求体上限由两者推导，不单独配置。
- 只发附件、不写文字是允许的：消息至少要有一个附件或非空文字。
- 安全：网关**永远不接受用户传入的 `uri`**。SDK 对非 `data:` 的 `uri` 会读取本地文件，因此 `uri` 只能由网关用 `data:` 前缀构造。所有新路由都必须带 `auth`。
- 规则只在网关的 `src/attachments.ts` 与配置中定义；playground 的 `attachments.ts` 保存一份相同的默认常量，仅用于提前提示。两处不一致时以网关为准，网关返回的 400 错误信息会说明真实原因。不新增接口下发规则。
- SDK 事实（已在 `node_modules/.pnpm/@opencode+core@2.4.1…` 中核实）：
  - 单附件硬上限 `MAX_ATTACHMENT_BYTES = 20 MB`，因此 `ATTACHMENT_MAX_MB` 必须 ≤ 20。
  - 用户附件只有 `text/plain` 会被内联进提示词；`data:` URL 的 MIME 会被忽略，改为按字节嗅探，UTF-8 文本会被嗅探为 `text/plain`。因此 `.md`、`.ts` 等文本附件只要以 `data:` URL 提交就能被正确内联。
  - 图片（png/jpeg/gif/webp）由 SDK 自动缩放。
- 资源：服务器只有 2 核、1735 MB 内存、无 swap。默认配置下单次请求体峰值约 27 MB。**不要在服务器上 `docker compose up --build`**（此前已因 OOM 卡死）。部署方式由用户决定。
- 日志不打印附件内容或 base64。
- 对用户可见的错误信息用中文，代码标识符保持英文。

**Checks:**

- 网关：`pnpm typecheck`，`pnpm vitest run <相关测试文件>`
- playground：`pnpm --filter bv-agent-playground typecheck`，`pnpm vitest run playground/src/<相关测试文件>`
- 最后一个任务：`pnpm typecheck && pnpm test`，以及 `pnpm --filter bv-agent-playground typecheck`

---

## 修订 1（2026-11-28，执行中）

Task 0 的 spike 结论：历史里用户附件的形状是 `data`（完整 base64）+ `mime` + `name`，不是 `media:<hash>` 引用。用户选择 **方案 C**，据此修订：

- **删除 Task 4**（媒体路由、`host.media`、`sessions.media`）。该任务未执行。
- **Task 5** 不新增 `mediaUrl`。
- **历史接口（Task 4 的替代）**：`sessions.history` 对用户消息的 `files` 只保留 `{ name }`，去掉 `data`，避免历史接口返回 base64 字节。
- **Task 6** 改为：`Attachment = { name: string }`，用户消息只显示文件名芯片，不渲染缩略图；乐观消息也只带 `name`。
- **Task 7** 验收改为断言附件文件名出现在消息中（发送后与刷新后），不再断言 `img[alt=…]`。

以下各任务以本修订为准。

## 修订 2（2026-11-28，审查后）

用户要求：附件可以下载、可以预览，并采纳审查提出的修复。以下修订覆盖前文对应内容：

- **类型判断**：附件类型改为由扩展名与文件内容决定，不再使用客户端传来的 MIME。`AttachmentBody` 只含 `name` 与 `data`；文本扩展名必须是合法 UTF-8，图片扩展名必须通过字节嗅探。客户端预检同样按扩展名判断。
- **下载路由**：`GET /sessions/:id/messages/:messageId/files/:index`，`Content-Disposition: attachment`，带 `X-Content-Type-Options: nosniff`。
- **预览路由**：`GET /sessions/:id/messages/:messageId/files/:index/preview`。图片以嗅探出的类型 inline 返回；UTF-8 文本以 `text/plain; charset=utf-8` 返回，超过 100 KB 截断并设置 `X-Preview-Truncated: true`；无法预览的数据返回 415。
- **历史接口**：仍只返回文件名，消息 ID 与附件下标由客户端拼接下载和预览地址。
- **会话层**：`sessions.attachment` 通过 `sdk.session.message.get` 按 ID 取单条消息，先做会话归属检查。
- **审查修复**：400 错误返回真实原因（zod 第一条错误的路径）；`ATTACHMENT_MAX_COUNT` 上限为 20；选文件改为全有或全无；代码注释改为英文；与网关默认值同步的风险以 shortcut 注释说明。

## Task 0: 用真实 SDK 核实两处未知（spike）

这一步只产出事实，不改应用代码。计划中 Task 4 和 Task 6 依赖这里的结论。

**Files:**

- Create: `.scratch/attachments/spike.ts`

**Interfaces:**

- Consumes: `createSdk` from `src/host.ts`（直接使用 SDK 原始接口）
- Produces: 控制台输出的两个结论：(a) 历史用户消息里附件的形状；(b) SDK 上取媒体字节的访问路径

**Checks:**

- `pnpm tsx .scratch/attachments/spike.ts`

- [ ] **Step 1: 写 spike 脚本**

```ts
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createSdk } from "../../src/host.ts";

const dir = resolve(".scratch/attachments/spike");
await mkdir(dir, { recursive: true });
const sdk = await createSdk({ isolatedHome: join(dir, "home"), providers: {} });
try {
  const experimental = (sdk as any).experimental ?? {};
  console.log("experimental keys:", Object.keys(experimental));
  console.log("media keys:", Object.keys(experimental.media ?? {}));

  const { id } = await sdk.sessions.create({
    location: { directory: dir },
    model: { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" },
  });
  const png = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");
  await sdk.sessions
    .prompt({ sessionID: id, text: "spike", files: [{ uri: `data:image/png;base64,${png}`, name: "a.png" }] })
    .catch((err) => console.log("prompt error (可接受，只要用户消息已落库):", err.message));

  const page = await sdk.message.list({ sessionID: id, type: "user", limit: 5 });
  console.log(JSON.stringify(page.data, null, 2));
} finally {
  await sdk.close();
}
```

Expected: 脚本能运行结束；`media keys` 输出一个非空数组或空数组（若为空，说明媒体接口不在 `experimental.media` 下，需继续查找）；历史输出里的用户消息带有 `files`。

- [ ] **Step 2: 运行 spike**

```bash
pnpm tsx .scratch/attachments/spike.ts
```

Expected: 记录两个结论。
- (a) 若 `files[0]` 含 `uri: "media:<64位hex>"`，则历史走 `MediaFileAttachment`，Task 4 与 Task 6 按本计划执行。若 `files[0]` 含 `data`（base64），则 Task 6 直接用 `data` 生成 `src`，Task 4 的媒体路由可以简化或删除，**停下来询问用户**。
- (b) 若 `media keys` 不包含 `get`，先在 `Object.keys(sdk)` 中查找取媒体的方法（`ExperimentalMediaGetInput` 的入参是 `{ hash }`），把实际路径写回本计划的 Task 4 再继续。

---

## Task 1: 配置项与附件校验（纯函数）

**Files:**

- Modify: `src/config.ts:6-16`（schema 增加两项）
- Modify: `src/config.test.ts`（新增用例）
- Create: `src/attachments.ts`
- Create: `src/attachments.test.ts`

**Interfaces:**

- Produces（`src/attachments.ts`）:
  - `AttachmentBody: z.ZodObject`，`AttachmentInput = { name: string; mime: string; data: string }`
  - `IMAGE_MIMES: string[]`、`TEXT_EXTENSIONS: string[]`
  - `AttachmentLimits = { maxBytes: number; maxCount: number }`
  - `PromptFile = { uri: string; name: string }`
  - `attachmentLimits(config: { ATTACHMENT_MAX_MB: number; ATTACHMENT_MAX_COUNT: number }): AttachmentLimits`
  - `bodyLimit(limits: AttachmentLimits): number`（字节数，供 koa-bodyparser `jsonLimit`）
  - `sniffImage(bytes: Uint8Array): string | undefined`
  - `toPromptFiles(items: AttachmentInput[], limits: AttachmentLimits): { ok: true; files: PromptFile[] } | { ok: false; error: string }`
- Consumes: 无

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/config.test.ts src/attachments.test.ts`

- [ ] **Step 1: 写配置的失败用例**

在 `src/config.test.ts` 的 `describe` 内追加：

```ts
it("defaults attachment limits to 5 MB and 4 files", () => {
  const config = loadConfig(valid);
  expect(config.ATTACHMENT_MAX_MB).toBe(5);
  expect(config.ATTACHMENT_MAX_COUNT).toBe(4);
});

it("rejects ATTACHMENT_MAX_MB above the SDK's 20 MB per-file cap", () => {
  expect(() => loadConfig({ ...valid, ATTACHMENT_MAX_MB: "21" })).toThrow();
});
```

Expected: 两个用例失败（字段还不存在）。

- [ ] **Step 2: 写 `toPromptFiles` 等的失败测试**

Create `src/attachments.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { attachmentLimits, bodyLimit, sniffImage, toPromptFiles } from "./attachments.ts";

const limits = { maxBytes: 16, maxCount: 2 };
const b64 = (text: string) => Buffer.from(text).toString("base64");
const PNG_HEAD = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");

describe("toPromptFiles", () => {
  it("turns a markdown file into a text data URI", () => {
    expect(toPromptFiles([{ name: "a.md", mime: "text/markdown", data: b64("hi") }], limits)).toEqual({
      ok: true,
      files: [{ uri: `data:text/plain;base64,${b64("hi")}`, name: "a.md" }],
    });
  });

  it("accepts an image whose bytes match its declared mime", () => {
    const result = toPromptFiles([{ name: "a.png", mime: "image/png", data: PNG_HEAD }], limits);
    expect(result.ok).toBe(true);
  });

  it("rejects an image mime whose bytes are not that image", () => {
    const result = toPromptFiles([{ name: "a.png", mime: "image/png", data: b64("hello") }], limits);
    expect(result).toEqual({ ok: false, error: "附件 a.png 的内容与图片类型不符" });
  });

  it("rejects more attachments than maxCount", () => {
    const item = { name: "a.txt", mime: "text/plain", data: b64("x") };
    expect(toPromptFiles([item, item, item], limits).ok).toBe(false);
  });

  it("rejects an attachment larger than maxBytes", () => {
    const result = toPromptFiles([{ name: "a.txt", mime: "text/plain", data: b64("x".repeat(17)) }], limits);
    expect(result.ok).toBe(false);
  });

  it("rejects an extension outside the whitelist", () => {
    const result = toPromptFiles([{ name: "a.exe", mime: "application/octet-stream", data: b64("x") }], limits);
    expect(result.ok).toBe(false);
  });

  it("rejects text that is not valid UTF-8", () => {
    const data = Buffer.from([0xff, 0xfe, 0xfd]).toString("base64");
    expect(toPromptFiles([{ name: "a.txt", mime: "text/plain", data }], limits).ok).toBe(false);
  });

  it("rejects data that is not strict base64", () => {
    expect(toPromptFiles([{ name: "a.txt", mime: "text/plain", data: "%%%" }], limits).ok).toBe(false);
  });

  it("keeps only the basename of the file name", () => {
    const result = toPromptFiles([{ name: "../../etc/a.txt", mime: "text/plain", data: b64("x") }], limits);
    expect(result.ok && result.files[0].name).toBe("a.txt");
  });
});

describe("sniffImage", () => {
  it("recognises the four supported image formats by signature", () => {
    expect(sniffImage(Buffer.from("89504e470d0a1a0a", "hex"))).toBe("image/png");
    expect(sniffImage(Buffer.from("ffd8ffe000", "hex"))).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF0000WEBP"))).toBe("image/webp");
    expect(sniffImage(Buffer.from("plain"))).toBeUndefined();
  });
});

describe("attachmentLimits / bodyLimit", () => {
  it("converts MB to bytes and derives the body limit from both caps", () => {
    const resolved = attachmentLimits({ ATTACHMENT_MAX_MB: 5, ATTACHMENT_MAX_COUNT: 4 });
    expect(resolved).toEqual({ maxBytes: 5 * 1024 * 1024, maxCount: 4 });
    expect(bodyLimit(resolved)).toBe(Math.ceil((4 * 5 * 1024 * 1024 * 4) / 3) + 64 * 1024);
  });
});
```

Expected: 全部失败（模块不存在）。

- [ ] **Step 3: 实现配置项**

Modify `src/config.ts`，在 `MODEL_ID` 之后、`})` 之前加入：

```ts
    ATTACHMENT_MAX_MB: z.coerce.number().positive().max(20, "SDK 单个附件上限为 20 MB").default(5),
    ATTACHMENT_MAX_COUNT: z.coerce.number().int().positive().default(4),
```

Expected: `config.test.ts` 通过。

- [ ] **Step 4: 实现 `src/attachments.ts`**

Create `src/attachments.ts`:

```ts
import { basename, extname } from "node:path";
import { z } from "zod";

export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const TEXT_EXTENSIONS = [".txt", ".md", ".json", ".csv", ".log", ".yaml", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java"];

export const AttachmentBody = z.object({
  name: z.string().min(1).max(255),
  mime: z.string(),
  data: z.string(),
});
export type AttachmentInput = z.infer<typeof AttachmentBody>;

export type AttachmentLimits = { maxBytes: number; maxCount: number };
export type PromptFile = { uri: string; name: string };

export const attachmentLimits = (config: { ATTACHMENT_MAX_MB: number; ATTACHMENT_MAX_COUNT: number }): AttachmentLimits => ({
  maxBytes: Math.floor(config.ATTACHMENT_MAX_MB * 1024 * 1024),
  maxCount: config.ATTACHMENT_MAX_COUNT,
});

export const bodyLimit = ({ maxBytes, maxCount }: AttachmentLimits) => Math.ceil((maxCount * maxBytes * 4) / 3) + 64 * 1024;

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG = Buffer.from("ffd8ff", "hex");

export function sniffImage(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(0, 8).equals(PNG)) return "image/png";
  if (head.subarray(0, 3).equals(JPEG)) return "image/jpeg";
  const magic = head.toString("latin1", 0, 6);
  if (magic === "GIF87a" || magic === "GIF89a") return "image/gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

export function toPromptFiles(
  items: AttachmentInput[],
  limits: AttachmentLimits,
): { ok: true; files: PromptFile[] } | { ok: false; error: string } {
  if (items.length > limits.maxCount) return { ok: false, error: `每条消息最多 ${limits.maxCount} 个附件` };
  const files: PromptFile[] = [];
  for (const item of items) {
    const name = basename(item.name);
    const bytes = Buffer.from(item.data, "base64");
    if (bytes.toString("base64") !== item.data) return { ok: false, error: `附件 ${name} 不是合法的 base64` };
    if (bytes.byteLength > limits.maxBytes) {
      return { ok: false, error: `附件 ${name} 超过 ${limits.maxBytes / 1024 / 1024} MB` };
    }
    let mime: string;
    if (IMAGE_MIMES.includes(item.mime)) {
      if (sniffImage(bytes) !== item.mime) return { ok: false, error: `附件 ${name} 的内容与图片类型不符` };
      mime = item.mime;
    } else if (TEXT_EXTENSIONS.includes(extname(name).toLowerCase())) {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return { ok: false, error: `附件 ${name} 不是 UTF-8 文本` };
      }
      mime = "text/plain";
    } else {
      return { ok: false, error: `不支持的附件类型：${name}` };
    }
    files.push({ uri: `data:${mime};base64,${item.data}`, name });
  }
  return { ok: true, files };
}
```

Expected: `src/attachments.test.ts` 与 `src/config.test.ts` 全部通过。

- [ ] **Step 5: 类型检查并运行相关测试**

```bash
pnpm typecheck
pnpm vitest run src/config.test.ts src/attachments.test.ts
```

Expected: 两个命令都通过。

---

## Task 2: 网关消息路由接收附件，并调整请求体上限

**Files:**

- Modify: `src/app.ts:9`（`MessageBody`），`src/app.ts:29-53`（`createApp` deps），`src/app.ts:106-138`（消息路由），`src/app.ts:204`（`bodyParser`）
- Modify: `src/server.ts`（读取 config，传入 `limits`）
- Modify: `src/app.test.ts`（`deps` 默认值、新增用例）

**Interfaces:**

- Consumes: `AttachmentBody`、`toPromptFiles`、`bodyLimit`、`AttachmentLimits`、`attachmentLimits`、`PromptFile` from `src/attachments.ts`（Task 1）
- Consumes: `sessions.send(userId, sessionId, { text, files }, signal)`（Task 3 改签名）
- Produces: `createApp` 的 deps 新增 `limits: AttachmentLimits`
- Produces: `POST /sessions/:id/messages` body: `{ text?: string; attachments?: AttachmentInput[] }`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 写失败用例**

在 `src/app.test.ts` 中修改 `deps()` 的默认值，增加 `limits`：

```ts
const deps = (over: Partial<Parameters<typeof createApp>[0]> = {}) =>
  ({
    verify: async (t: string) => (t === "good" ? { userId: "alice" } : null),
    workspaces: { provision: async (userId: string) => ({ directory: `/ws/${userId}` }) },
    oauth: {
      start: (_u: string, s: string) => `http://auth.local/authorize?server=${s}`,
      complete: async () => ({ userId: "alice", server: "secure" }),
      accessToken: async () => "AT",
    },
    sessions: sessionsStub(),
    forms: formsStub(),
    limits: { maxBytes: 16, maxCount: 2 },
    ...over,
  }) as unknown as Parameters<typeof createApp>[0];
```

在 `describe("routes")` 之后追加一个新的 `describe`：

```ts
describe("message attachments", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64");

  it("forwards text and converted files to sessions.send", async () => {
    const calls: unknown[] = [];
    const sessions = sessionsStub({ send: async (...args: unknown[]) => (calls.push(args), { kind: "not-found" }) });
    await withServer(createApp(deps({ sessions })), async (base) => {
      await postJson(base, "/sessions/ses_1/messages", {
        text: "看这个",
        attachments: [{ name: "a.md", mime: "text/markdown", data: b64("hi") }],
      });
    });
    expect(calls[0]).toMatchObject([
      "alice",
      "ses_1",
      { text: "看这个", files: [{ uri: `data:text/plain;base64,${b64("hi")}`, name: "a.md" }] },
    ]);
  });

  it("accepts an attachment without text", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", {
        attachments: [{ name: "a.md", mime: "text/markdown", data: b64("hi") }],
      });
      expect(res.status).toBe(200);
    });
  });

  it("rejects a message with neither text nor attachments", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", { text: "   " });
      expect(res.status).toBe(400);
    });
  });

  it("rejects an attachment that fails validation with its reason", async () => {
    await withServer(createApp(deps()), async (base) => {
      const res = await postJson(base, "/sessions/ses_1/messages", {
        attachments: [{ name: "a.exe", mime: "application/octet-stream", data: b64("x") }],
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("不支持的附件类型");
    });
  });
});
```

同时确认 `src/app.test.ts` 中第 98、112、132 行的 `send` 桩仍能正确记录参数（它们只记录参数，不依赖签名，通常无需修改）。

Expected: 新用例失败（路由还未接收 `attachments`）。

- [ ] **Step 2: 实现路由**

Modify `src/app.ts`。顶部 import 增加：

```ts
import { AttachmentBody, bodyLimit, toPromptFiles, type AttachmentLimits, type PromptFile } from "./attachments.ts";
```

替换 `MessageBody`：

```ts
const MessageBody = z
  .object({ text: z.string().default(""), attachments: z.array(AttachmentBody).optional() })
  .refine((body) => body.text.trim() !== "" || (body.attachments?.length ?? 0) > 0, {
    message: "text or attachments is required",
  });
```

`createApp` 的 deps 增加一行 `limits: AttachmentLimits;`，并把 `sessions.send` 的类型签名改为：

```ts
    send(
      userId: string,
      sessionId: string,
      input: { text: string; files: PromptFile[] },
      signal: AbortSignal,
    ): Promise<SendResult>;
```

替换 `router.post("/sessions/:id/messages", ...)` 的前半段（校验与 send 调用）：

```ts
  router.post("/sessions/:id/messages", auth, async (ctx) => {
    const parsed = MessageBody.safeParse(ctx.request.body);
    if (!parsed.success) {
      ctx.status = 400;
      ctx.body = { error: "text or attachments is required" };
      return;
    }
    const files = toPromptFiles(parsed.data.attachments ?? [], deps.limits);
    if (!files.ok) {
      ctx.status = 400;
      ctx.body = { error: files.error };
      return;
    }
    const controller = new AbortController();
    ctx.res.on("close", () => controller.abort());
    const result = await deps.sessions.send(
      ctx.state.userId,
      ctx.params.id,
      { text: parsed.data.text, files: files.files },
      controller.signal,
    );
```

其余 `switch (result.kind)` 保持不变。

把文件末尾的 `app.use(bodyParser());` 改为：

```ts
  app.use(bodyParser({ jsonLimit: bodyLimit(deps.limits) }));
```

- [ ] **Step 3: 装配 `src/server.ts`**

在 `src/server.ts` 顶部 import 增加 `import { attachmentLimits } from "./attachments.ts";`，并把 `createApp` 调用改为：

```ts
const app = createApp({
  verify: createVerifier(config.BACKEND_ME_URL),
  workspaces,
  oauth,
  sessions,
  forms,
  limits: attachmentLimits(config),
});
```

Expected: `server.ts` 无语法错误；`sessions` 的类型会在 Task 3 对齐，若此时报错，属于预期，Task 3 完成后再统一通过。

- [ ] **Step 4: 运行测试**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 通过。若 `sessionsStub` 的断言因签名变化失败，把对应断言改为新签名即可。

---

## Task 3: 会话与 Host 把 `files` 透传给 SDK

**Files:**

- Modify: `src/host.ts:78`（`Host.sessions.prompt` 类型），`src/host.ts:111-113`（实现）
- Modify: `src/sessions.ts:24-30`（deps 类型不变），`src/sessions.ts:45-65`（`startRun`），`src/sessions.ts:85-101`（`send`）
- Modify: `src/sessions.test.ts`（第 29、123-127、160、356 行的调用与断言）
- Modify: `src/host.test.ts:127-131`

**Interfaces:**

- Produces: `Host.sessions.prompt(input: { sessionId: string; text: string; files?: PromptFile[] }): Promise<void>`
- Produces: `send(userId, sessionId, input: { text: string; files: PromptFile[] }, signal): Promise<SendResult>`
- Consumes: `PromptFile` from `src/attachments.ts`（Task 1）

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts src/host.test.ts src/app.test.ts`

- [ ] **Step 1: 写失败用例**

在 `src/host.test.ts` 的 `it("maps sessionId to the SDK's sessionID for prompt and interrupt")` 之后追加：

```ts
it("passes attachment files through to the SDK prompt", async () => {
  const { host, calls } = fakeHost();
  const files = [{ uri: "data:text/plain;base64,aGk=", name: "a.md" }];
  await host.sessions.prompt({ sessionId: "ses_1", text: "hi", files });
  expect(calls.prompt).toEqual([{ sessionID: "ses_1", text: "hi", files }]);
});
```

（`fakeHost` 指 `host.test.ts` 中现有构造 host 与 `calls` 的辅助函数；若名称不同，沿用该文件里第 127 行附近的写法。）

在 `src/sessions.test.ts` 中，把 `"prompts the Session with the user's text"` 的断言改为：

```ts
expect(fake.log.prompts).toEqual([{ sessionId: "ses_1", text: "hi", files: [] }]);
```

并把所有 `sessions.send("alice", "ses_1", "hi", signal)` 形式的调用（第 29、160、356 行）改为：

```ts
sessions.send("alice", "ses_1", { text: "hi", files: [] }, signal)
```

Expected: 上述断言在实现前失败。

- [ ] **Step 2: 实现 `host.ts`**

把 `Host.sessions.prompt` 类型改为：

```ts
    prompt(input: { sessionId: string; text: string; files?: PromptFile[] }): Promise<void>;
```

（`host.ts` 顶部 `import type { PromptFile } from "./attachments.ts";`。）

实现改为：

```ts
      async prompt({ sessionId, text, files }) {
        await sdk.sessions.prompt({ sessionID: sessionId, text, files });
      },
```

- [ ] **Step 3: 实现 `sessions.ts`**

把 `startRun` 与 `send` 的文本参数替换为消息对象：

```ts
  const startRun = (userId: string, sessionId: string, input: { text: string; files: PromptFile[] }, signal: AbortSignal) => {
```

其中 `await deps.host.sessions.prompt({ sessionId, text });` 改为：

```ts
        await deps.host.sessions.prompt({ sessionId, text: input.text, files: input.files });
```

`send` 改为：

```ts
  const send = async (
    userId: string,
    sessionId: string,
    input: { text: string; files: PromptFile[] },
    signal: AbortSignal,
  ): Promise<SendResult> => {
```

内部 `const sse = startRun(userId, sessionId, input, signal);`。

文件顶部 import 增加 `import type { PromptFile } from "./attachments.ts";`。

- [ ] **Step 4: 运行测试与类型检查**

```bash
pnpm typecheck
pnpm vitest run src/sessions.test.ts src/host.test.ts src/app.test.ts
```

Expected: 全部通过。这一步之后 Task 2 中 `server.ts` 的类型错误应当消失。

---

## Task 4: 媒体路由（历史里的图片缩略图）

Task 0 的结论决定本任务的取媒体方式。下面按 Task 0 核实的路径 `sdk.experimental.media.get({ hash })` 编写；若 Task 0 结论不同，先修正 `host.ts` 中的 `media.get` 实现再继续。

**Files:**

- Modify: `src/host.ts`（`Host` 类型增加 `media`，`adaptSdk` 实现）
- Modify: `src/sessions.ts`（增加 `media` 方法）
- Modify: `src/app.ts`（增加路由）
- Modify: `src/sessions.test.ts`、`src/app.test.ts`（新增用例）

**Interfaces:**

- Produces: `Host.media.get(hash: string): Promise<Uint8Array>`
- Produces: `sessions.media(userId, sessionId, hash): Promise<{ kind: "not-found" } | { kind: "ok"; bytes: Uint8Array }>`
- Produces: `GET /sessions/:id/media/:hash` → `200` 且 `Content-Type` 为嗅探出的图片类型；否则 `404`
- Consumes: `sniffImage` from `src/attachments.ts`；`host.messages.list`（已有）

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/sessions.test.ts src/app.test.ts src/host.test.ts`

- [ ] **Step 1: 写失败用例**

在 `src/sessions.test.ts` 追加（`fake` 指该文件中已有的假 host 构造；需要它能返回含 `files` 的用户消息，并记录 `media.get` 调用）：

```ts
describe("media", () => {
  const hash = "a".repeat(64);

  it("returns the bytes only for a message of this session that references the hash", async () => {
    const fake = fakeHostWithMedia({
      messages: [{ type: "user", text: "", files: [{ uri: `media:${hash}`, name: "a.png" }] }],
      media: { [hash]: new Uint8Array([1, 2, 3]) },
    });
    const sessions = createSessions(depsFor(fake));
    const result = await sessions.media("alice", "ses_1", hash);
    expect(result).toEqual({ kind: "ok", bytes: new Uint8Array([1, 2, 3]) });
  });

  it("returns not-found when no user message in the session references the hash", async () => {
    const fake = fakeHostWithMedia({ messages: [{ type: "user", text: "hi", files: [] }], media: {} });
    const sessions = createSessions(depsFor(fake));
    expect(await sessions.media("alice", "ses_1", hash)).toEqual({ kind: "not-found" });
  });

  it("returns not-found for a session owned by someone else", async () => {
    const fake = fakeHostWithMedia({ messages: [{ type: "user", text: "", files: [{ uri: `media:${hash}`, name: "a.png" }] }], media: { [hash]: new Uint8Array([1]) } });
    const sessions = createSessions(depsFor(fake, { directoryOf: () => "/ws/bob" }));
    expect(await sessions.media("alice", "ses_1", hash)).toEqual({ kind: "not-found" });
  });
});
```

（`fakeHostWithMedia` 与 `depsFor` 基于 `sessions.test.ts` 现有的假 host 与 deps 工厂扩展而来；若现有工厂不便扩展，就在该文件内新建，保持同样的 `sessions.get` / `messages.list` 形状。）

Expected: 失败（`media` 方法不存在）。

- [ ] **Step 2: 实现 `host.ts`**

`Host` 类型增加：

```ts
  media: { get(hash: string): Promise<Uint8Array> };
```

`adaptSdk` 返回对象增加：

```ts
    media: {
      get: async (hash) => (sdk as any).experimental.media.get({ hash }),
    },
```

（`as any` 与现有 `SdkFormApi` 的处理方式一致：SDK 公开类型不含该路径，需在注释中说明；这里注释为 `// experimental.media is absent from the SDK's public types in 2.4.1`。）

- [ ] **Step 3: 实现 `sessions.ts`**

在 `createSessions` 内部（`owned` 之后）增加：

```ts
  const referencesMedia = async (sessionId: string, hash: string) => {
    let cursor: string | undefined;
    do {
      const page = await deps.host.messages.list({ sessionId, type: "user", limit: 200, cursor });
      const found = page.data.some((message) =>
        (message as { files?: { uri?: string }[] }).files?.some((file) => file.uri === `media:${hash}`),
      );
      if (found) return true;
      cursor = page.cursor.next;
    } while (cursor);
    return false;
  };
```

在 `createSessions` 返回对象中增加：

```ts
    async media(userId: string, sessionId: string, hash: string) {
      if (!(await owned(userId, sessionId))) return { kind: "not-found" as const };
      if (!(await referencesMedia(sessionId, hash))) return { kind: "not-found" as const };
      return { kind: "ok" as const, bytes: await deps.host.media.get(hash) };
    },
```

- [ ] **Step 4: 实现路由 `src/app.ts`**

在 `router.get("/sessions/:id/messages", ...)` 之前增加：

```ts
  router.get("/sessions/:id/media/:hash", auth, async (ctx) => {
    if (!/^[0-9a-f]{64}$/.test(ctx.params.hash)) {
      ctx.status = 404;
      return;
    }
    const result = await deps.sessions.media(ctx.state.userId, ctx.params.id, ctx.params.hash);
    if (result.kind === "not-found") {
      ctx.status = 404;
      return;
    }
    ctx.type = sniffImage(result.bytes) ?? "application/octet-stream";
    ctx.body = Buffer.from(result.bytes);
  });
```

`app.ts` 的 import 增加 `sniffImage`；`createApp` 的 `sessions` deps 类型增加：

```ts
    media(
      userId: string,
      sessionId: string,
      hash: string,
    ): Promise<{ kind: "not-found" } | { kind: "ok"; bytes: Uint8Array }>;
```

- [ ] **Step 5: 路由测试**

在 `src/app.test.ts` 追加：

```ts
it("serves a referenced media hash and 404s for an unknown one", async () => {
  const hash = "b".repeat(64);
  const sessions = sessionsStub({
    media: async (_u: string, _s: string, h: string) =>
      h === hash ? { kind: "ok", bytes: Buffer.from("89504e470d0a1a0a", "hex") } : { kind: "not-found" },
  });
  await withServer(createApp(deps({ sessions })), async (base) => {
    const ok = await fetch(`${base}/sessions/ses_1/media/${hash}`, { headers: { cookie: "admin-token=good" } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    const missing = await fetch(`${base}/sessions/ses_1/media/${"c".repeat(64)}`, { headers: { cookie: "admin-token=good" } });
    expect(missing.status).toBe(404);
  });
});
```

Expected: 通过。

- [ ] **Step 6: 类型检查与测试**

```bash
pnpm typecheck
pnpm vitest run src/sessions.test.ts src/app.test.ts src/host.test.ts
```

Expected: 全部通过。

---

## Task 5: playground 上传附件、随消息发送

**Files:**

- Create: `playground/src/attachments.ts`（默认常量、读文件、提前校验）
- Create: `playground/src/attachments.test.ts`
- Modify: `playground/src/api.ts:39-53`（`sendMessage`），新增 `mediaUrl`
- Modify: `playground/src/api.test.ts`（sendMessage 的 body 断言，新增）
- Modify: `playground/src/App.tsx`（状态、文件选择、待发送列表、`send`；第 266-300 行与第 393-404 行）

**Interfaces:**

- Produces（`attachments.ts`）:
  - `LIMITS = { maxBytes: number; maxCount: number }`（默认 `5 MB` 与 `4` 个，与网关默认值一致）
  - `IMAGE_MIMES: string[]`、`TEXT_EXTENSIONS: string[]`、`ACCEPT: string`（`<input accept>` 用）
  - `type OutgoingAttachment = { name: string; mime: string; data: string }`
  - `checkAttachment(file: File): string | undefined`（返回错误信息或 `undefined`）
  - `readAttachment(file: File): Promise<OutgoingAttachment>`
- Produces（`api.ts`）:
  - `sendMessage(sessionId: string, input: { text: string; attachments: OutgoingAttachment[] }, signal, onEvent): Promise<void>`
  - `mediaUrl(sessionId: string, hash: string): string`
- Consumes: 网关 `POST /sessions/:id/messages`（Task 2）

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run playground/src/attachments.test.ts playground/src/api.test.ts`

- [ ] **Step 1: 写失败用例**

Create `playground/src/attachments.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { LIMITS, checkAttachment } from "./attachments.ts";

describe("checkAttachment", () => {
  it("accepts a whitelisted extension", () => {
    expect(checkAttachment(new File(["hi"], "a.md", { type: "text/markdown" }))).toBeUndefined();
  });

  it("accepts a whitelisted image mime", () => {
    expect(checkAttachment(new File(["x"], "a.png", { type: "image/png" }))).toBeUndefined();
  });

  it("rejects an unsupported type with its file name", () => {
    expect(checkAttachment(new File(["x"], "a.exe", { type: "application/octet-stream" }))).toBe("不支持的附件类型：a.exe");
  });

  it("rejects a file over the default size limit", () => {
    const big = new File([new Uint8Array(LIMITS.maxBytes + 1)], "a.md", { type: "text/markdown" });
    expect(checkAttachment(big)).toBe("a.md 超过 5 MB");
  });
});
```

在 `playground/src/api.test.ts` 追加（沿用该文件现有的 `fetch` 桩写法）：

```ts
it("posts text and attachments as JSON", async () => {
  let body: unknown;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response("", { status: 200 });
  }) as typeof fetch;
  await sendMessage("ses_1", { text: "hi", attachments: [{ name: "a.md", mime: "text/markdown", data: "aGk=" }] }, new AbortController().signal, () => {});
  expect(body).toEqual({ text: "hi", attachments: [{ name: "a.md", mime: "text/markdown", data: "aGk=" }] });
});
```

（`new Response("")` 不含 SSE，`readEvents` 会直接结束；如需避免读取空 body 报错，桩返回 `new Response(null, { status: 200 })` 亦可，以该文件现有写法为准。）

Expected: 失败。

- [ ] **Step 2: 实现 `playground/src/attachments.ts`**

```ts
// 与网关 src/attachments.ts 的默认值保持一致，仅用于提前提示；网关校验为准
export const LIMITS = { maxBytes: 5 * 1024 * 1024, maxCount: 4 };
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const TEXT_EXTENSIONS = [".txt", ".md", ".json", ".csv", ".log", ".yaml", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java"];
export const ACCEPT = [...IMAGE_MIMES, ...TEXT_EXTENSIONS].join(",");

export type OutgoingAttachment = { name: string; mime: string; data: string };

export function checkAttachment(file: File): string | undefined {
  if (file.size > LIMITS.maxBytes) return `${file.name} 超过 ${LIMITS.maxBytes / 1024 / 1024} MB`;
  const dot = file.name.lastIndexOf(".");
  const ext = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!IMAGE_MIMES.includes(file.type) && !TEXT_EXTENSIONS.includes(ext)) return `不支持的附件类型：${file.name}`;
  return undefined;
}

export function readAttachment(file: File): Promise<OutgoingAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, mime: file.type, data: String(reader.result).split(",")[1] });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
```

Expected: `attachments.test.ts` 通过。

- [ ] **Step 3: 实现 `playground/src/api.ts`**

增加 `mediaUrl`，并替换 `sendMessage`：

```ts
export const mediaUrl = (sessionId: string, hash: string) => `/sessions/${sessionId}/media/${hash}`;

export async function sendMessage(
  sessionId: string,
  input: { text: string; attachments: { name: string; mime: string; data: string }[] },
  signal: AbortSignal,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const res = await fetch(`/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw await httpError(res);
  await readEvents(res.body!, onEvent);
}
```

Expected: `api.test.ts` 通过。

- [ ] **Step 4: 修改 `playground/src/App.tsx`**

1. 新增状态（与现有 `input` 状态放在一起）：

```ts
const [pending, setPending] = useState<OutgoingAttachment[]>([]);
```

2. 新增选择文件的处理函数。先检查总数，再逐个校验与读取：

```ts
const pick = async (e: ChangeEvent<HTMLInputElement>) => {
  const files = Array.from(e.target.files ?? []);
  e.target.value = "";
  if (pending.length + files.length > LIMITS.maxCount) return setError(`每条消息最多 ${LIMITS.maxCount} 个附件`);
  for (const file of files) {
    const problem = checkAttachment(file);
    if (problem) return setError(problem);
    const attachment = await readAttachment(file);
    setPending((list) => [...list, attachment]);
  }
};
```

（`setError` 沿用文件中现有的错误提示状态，若其名称不同以实际为准。）

3. `send` 的守卫与发送内容：

```ts
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if ((!text && pending.length === 0) || !sessionId || busy || removing.current) return;
    const attachments = pending;
    const controller = new AbortController();
    abort.current = controller;
    setInput("");
    setPending([]);
    setError(null);
    setBusy(true);
    setFollowing(true);
    followingRef.current = true;
    setMessages((m) => [
      ...m,
      {
        role: "user",
        text,
        files: attachments.map((a) => ({ name: a.name, src: `data:${a.mime};base64,${a.data}` })),
      },
      { role: "agent", reply: { parts: [], status: "streaming", forms: [], live: true } },
    ]);
    try {
      await sendMessage(sessionId, { text, attachments }, controller.signal, (event) =>
        setMessages((m) => updateLastAgent(m, (r) => applyEvent(r, event))),
      );
```

在 `catch` 中，把 `if (err instanceof HttpError) setInput(text);` 改为同时恢复附件：

```ts
        if (err instanceof HttpError) {
          setInput(text);
          setPending(attachments);
        }
```

4. 表单区域（约第 393-404 行）改为包含附件选择与待发送列表：

```tsx
      {pending.length > 0 && (
        <ul className="pending">
          {pending.map((a, i) => (
            <li key={i}>
              {a.name}
              <button type="button" onClick={() => setPending((list) => list.filter((_, j) => j !== i))}>
                移除
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={send}>
        <label>
          添加附件
          <input type="file" multiple hidden accept={ACCEPT} onChange={pick} />
        </label>
        <input value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} placeholder="输入消息" />
        {busy ? (
          <button type="button" onClick={() => abort.current?.abort()}>
            停止生成
          </button>
        ) : (
          <button type="submit" disabled={!input.trim() && pending.length === 0}>
            发送
          </button>
        )}
      </form>
```

（`label` 包裹 `hidden` 的 `input`，点击文字即可打开选择框。）

5. `App.tsx` 顶部 import 增加：`import { mediaUrl } from "./api.ts";`，`import { ACCEPT, LIMITS, checkAttachment, readAttachment, type OutgoingAttachment } from "./attachments.ts";`，并把 `ChangeEvent` 加入 React 的 import。

Expected: `pnpm --filter bv-agent-playground typecheck` 通过。

---

## Task 6: 历史回放里渲染附件

**Files:**

- Modify: `playground/src/reply.ts:1-10`（`Message` 类型）
- Modify: `playground/src/transcript.ts:16-22`（`RawMessage`）、`playground/src/transcript.ts:66-72`（用户消息分支）
- Modify: `playground/src/transcript.test.ts`（新增用例）
- Modify: `playground/src/App.tsx:361`（用户消息渲染处）

**Interfaces:**

- Produces（`reply.ts`）: `type Attachment = { name: string; hash?: string; src?: string }`；`Message` 的用户分支变为 `{ role: "user"; text: string; files?: Attachment[] }`
- Produces（`transcript.ts`）: `toMessages` 输出的用户消息带 `files`
- Consumes: 历史消息中的 `files`（Task 0 确认的形状：`uri: "media:<hash>"` 或 `data`）；`mediaUrl`（Task 5）

**Checks:**

- `pnpm --filter bv-agent-playground typecheck`
- `pnpm vitest run playground/src/transcript.test.ts`

- [ ] **Step 1: 写失败用例**

在 `playground/src/transcript.test.ts` 追加：

```ts
it("keeps a user message's attachments, by media hash or inline data", () => {
  const hash = "d".repeat(64);
  const [message] = toMessages([
    {
      type: "user",
      text: "看图",
      files: [
        { uri: `media:${hash}`, name: "a.png" },
        { data: "aGk=", mime: "text/plain", source: { type: "inline" }, name: "b.md" },
      ],
    },
  ]);
  expect(message).toEqual({
    role: "user",
    text: "看图",
    files: [
      { name: "a.png", hash },
      { name: "b.md", src: "data:text/plain;base64,aGk=" },
    ],
  });
});
```

Expected: 失败（用户消息还没有 `files`）。

- [ ] **Step 2: 实现**

`playground/src/reply.ts`：

```ts
export type Attachment = { name: string; hash?: string; src?: string };
export type Message = { role: "user"; text: string; files?: Attachment[] } | { role: "agent"; reply: Reply };
```

`playground/src/transcript.ts`：`RawMessage` 增加 `files?: unknown[];`；在文件内增加：

```ts
type RawFile = { name?: string; uri?: string; data?: string; mime?: string };

const attachmentsOf = (files: unknown[] = []): Attachment[] =>
  files.map((item) => {
    const file = item as RawFile;
    const name = file.name ?? "附件";
    if (file.uri?.startsWith("media:")) return { name, hash: file.uri.slice("media:".length) };
    if (file.data !== undefined) return { name, src: `data:${file.mime ?? "text/plain"};base64,${file.data}` };
    return { name };
  });
```

（顶部 import 增加 `type Attachment`。）

用户消息分支改为：

```ts
    if (message.type === "user" && typeof message.text === "string") {
      close();
      messages.push({ role: "user", text: message.text, files: attachmentsOf(message.files) });
      continue;
    }
```

- [ ] **Step 3: 渲染 `App.tsx`**

定位第 361 行附近 `m.role === "user" ? (` 的分支。在用户消息文本之后增加附件渲染：

```tsx
{m.files?.map((a, i) =>
  IMAGE_EXT.test(a.name) ? (
    <img key={i} alt={a.name} src={a.src ?? mediaUrl(sessionId!, a.hash!)} style={{ maxWidth: 160, display: "block" }} />
  ) : (
    <span key={i} className="chip">📎 {a.name}</span>
  ),
)}
```

在 `App.tsx` 模块顶层定义：

```ts
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
```

说明：媒体引用只含哈希，不含 MIME，因此用文件名后缀判断是否渲染为图片。这是一个已知的折中，写入计划的 Assumptions。

Expected: `transcript.test.ts` 通过；`pnpm --filter bv-agent-playground typecheck` 通过。

---

## Task 7: 浏览器验收与全量测试

这一任务之所以需要浏览器：它覆盖「选择文件 → 发送 → 刷新 → 历史缩略图」这一条多步骤、跨前后端的用户流程，单元测试无法证明渲染结果。

**Files:**

- Create: `.scratch/attachments/e2e-attachments.mjs`（Playwright 脚本，仅用于本地验收，不提交为生产代码）

**Interfaces:**

- Consumes: 本地运行的网关与 playground；playground 通过 `GATEWAY_URL` 指向本地网关（见下方 Step 1 的前置条件）

**前置条件：**

- 启动本地网关（`pnpm quickstart` 会同时启动网关与 playground，此时 playground 的代理必须指向本地网关）。
- 若单独启动 playground，设置 `GATEWAY_URL=http://127.0.0.1:4400`，否则代理会转到远程服务器（默认值），测到的是远程旧代码。
- 注意：验收发送消息会真实调用 dmxapi 模型，产生少量费用。

**Checks:**

- `pnpm typecheck && pnpm test`
- `pnpm --filter bv-agent-playground typecheck`

- [ ] **Step 1: 写 Playwright 脚本**

```js
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto("http://localhost:5173");
await page.getByLabel("admin-token").fill("dev-token");
await page.getByRole("button", { name: "进入" }).click();
await page.getByRole("button", { name: "新建会话" }).click();

await page.locator('input[type="file"]').setInputFiles({
  name: "pixel.png",
  mimeType: "image/png",
  buffer: Buffer.from("89504e470d0a1a0a0000000d", "hex"),
});
await page.getByText("pixel.png").waitFor();
await page.getByRole("button", { name: "发送" }).click();
await page.locator('img[alt="pixel.png"]').first().waitFor({ timeout: 15000 });

await page.reload();
await page.getByRole("button", { name: "新建会话" }).waitFor();
await page.getByText("pixel.png").first().waitFor({ timeout: 15000 });

await browser.close();
console.log("ok");
```

Expected: 脚本输出 `ok`。发送后用户消息中出现 `img[alt="pixel.png"]`；刷新后历史中仍能找到 `pixel.png`（图片或名称）。

- [ ] **Step 2: 运行验收**

按前置条件启动服务后：

```bash
node .scratch/attachments/e2e-attachments.mjs
```

Expected: 输出 `ok`。若失败，截图并把失败步骤告诉用户，不要改断言来迎合实现。

- [ ] **Step 3: 全量测试**

```bash
pnpm typecheck
pnpm test
pnpm --filter bv-agent-playground typecheck
```

Expected: 三条命令全部通过。注意：`integration.test.ts` 与部分 SDK 相关测试可能因 `skipped` 而不计入，记录跳过数量即可。

- [ ] **Step 4: 部署注意**

本计划不包含部署。部署前需要用户确认方式，因为服务器无法在线构建。建议：本地构建镜像后推送，或先给服务器加 2 GB swap。

---

## Self-review 记录

- 需求覆盖：类型（Task 1）、上传方式（Task 2 + Task 5）、可配置上限（Task 1 + Task 2）、只发附件（Task 2）、历史回放（Task 4 + Task 6）、术语（已在 `CONTEXT.md`）。
- 规则单一来源：网关规则只在 `src/attachments.ts` 与配置中；playground 的常量仅用于提前提示，已在 Global Constraints 说明以网关为准。
- 接口一致性：`PromptFile`、`AttachmentLimits`、`send` 的 `{ text, files }` 形状在 Task 1–3 中保持一致。
- 占位符检查：各步骤均给出代码或明确命令；Task 0 与 Task 4 的不确定项已指明回退路径。

## Assumptions 与未解决问题

1. **Task 0 的结论可能改变 Task 4 和 Task 6**：如果历史里附件是 `data` 而不是 `media:` 引用，媒体路由可以删除，需先与用户确认。
2. 媒体引用不含 MIME，playground 用文件名后缀判断是否渲染为图片。这是折中，不是精确判断。
3. `sessions.test.ts`、`host.test.ts` 的假 host 辅助函数名称以文件中实际写法为准，计划里给出的是期望形状。
4. 文本白名单仅列举常见后缀，可以后续扩充，不影响架构。
5. playground 的默认上限是硬编码常量。若服务器改了 `ATTACHMENT_MAX_MB` 或 `ATTACHMENT_MAX_COUNT`，需要同时更新 `playground/src/attachments.ts`，否则前端提示与服务器不一致（服务器仍会以 400 拒绝，并给出真实上限）。
6. 未新增 ADR：该决定可逆，成本低，不符合 domain-modeling 中 ADR 的三个条件。
7. 不包含部署（见 Task 7 Step 4）。
