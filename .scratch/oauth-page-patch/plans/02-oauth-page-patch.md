# 02: 授权结果页可定制（pnpm patch，pnpm 8.15.9，SDK 2.4.3）

**Goal:** 让 SDK 在 MCP 授权完成后渲染的成功页、失败页可以由部署方通过一个 JSON 文件定制 logo、文案、标题后缀、语言、配色和自动关闭延迟；不配置时页面与现在逐字节相同。同时把仓库整体切到 pnpm 8.15.9 和 `@opencode/sdk` 2.4.3。

**Architecture:** 先把仓库切到 pnpm 8.15.9 并把 SDK 固定为 2.4.3（重新生成 lockfile）。再用 pnpm 自带的补丁机制给 `@opencode/core@2.4.3` 打补丁：补丁只在 `success2` / `error2` / `renderCard` / `renderDocument` 里读取全局钩子 `globalThis[Symbol.for("bv-agent.oauthPage")]`，钩子缺省时走原来的路径。网关新增 `src/oauth-page.ts`：用 zod 校验 `OAUTH_PAGE_CONFIG` 指向的 JSON 文件，启动时设置钩子。数据流：`OAUTH_PAGE_CONFIG` → `loadOauthPageConfig` → `installOauthPage` → 全局钩子 → 补丁后的渲染函数。

**Tech Stack:** TypeScript、zod、vitest、pnpm 8.15.9（`pnpm.patchedDependencies`）。

**Spec:** 对话中已确认的需求（见 Global Constraints）；依据 `docs/adr/0005-patch-sdk-oauth-page-with-pnpm.md` 与 `CONTEXT.md`（新增术语“授权结果页”）。

**Ticket:** 无（口头需求）。

**Global Constraints:**

- 补丁方式：pnpm 自带的补丁机制，**不用** `patch-package`（ADR 0005）。
- 包管理器固定为 pnpm 8.15.9（`package.json` 的 `packageManager`），本机 `pnpm --version` 已经是 8.15.9；`@opencode/sdk` 固定为精确版本 `2.4.3`（补丁绑定在 `@opencode/core@2.4.3`）。
- **不处理 Docker**：用户确认 Docker 不存在。`Dockerfile`、`.dockerignore` 保持不动。
- 范围：只改 `success2`、`error2`（MCP 授权用到的）；不碰 `bootstrap2`。配置是全局一份，不按用户或请求语言切换。
- 可定制项：logo（`brandHtml`，原样输出的可信 HTML/SVG）、成功页和失败页各自的 `title` / `headline` / `message` / `footnote`（`message` 支持 `{provider}` 占位，文案一律转义）、标题后缀 `titleSuffix`（空串表示不加后缀）、`lang`、浅色和深色的 CSS 变量覆盖 `cssVars`、自动关闭延迟 `autoCloseMs`（数字毫秒，或 `false` 关闭）。
- 不配置（钩子缺省，或某字段缺省）时输出与 SDK 原来逐字节相同（已验证 SDK 2.4.3 的默认输出与 2.4.1 完全一致）。
- 配置文件无效时网关启动失败（fail fast），错误信息要带 `OAUTH_PAGE_CONFIG` 和路径；CSS 变量名必须是 `--小写-字母数字`，值不能含 `; { } < >`。
- 环境变量 `OAUTH_PAGE_CONFIG` 可选，指向 JSON 文件路径。
- 升级 SDK 后补丁失效要由测试报错（ADR 0005 的代价）。
- SDK 从 2.4.1 升到 2.4.3 带来的行为变化要靠现有测试和真实授权流程验证，发现回归就停下来报告。
- 不擅自 commit：全部任务完成后先给用户 review。

**Checks:** `pnpm typecheck`；`pnpm test`（根目录，含 playground 测试）。

## 修订 1：简化为只配置“品牌名”（用户在评审后提出）

用户反馈配置太复杂，**只保留替换 “OpenCode” 的那一部分**。本修订取代下面 Task 2 到 Task 5 中关于 JSON 文件、`lang`、`titleSuffix`、`brandHtml`、`autoCloseMs`、`cssVars`、`success`/`error` 文案的全部内容；Task 1（pnpm 8.15.9 与 SDK 2.4.3）不变。

**新设计：**

- 唯一的配置是环境变量 `OAUTH_PAGE_BRAND`（一个字符串，如 `OneSource Connect`）；不设置，或设为空串，页面与 SDK 原样逐字节相同。不再有 JSON 文件和 zod 对象。
- 补丁里 `name()` 返回钩子上的品牌名（缺省为 `"OpenCode"`），并替换页面里的 5 处英文文案、标题后缀和 logo：
  - `success2`：`OpenCode is now connected to {provider}.` / `OpenCode is now authorized.`
  - `error2`：`OpenCode couldn't finish connecting to {provider}.` / `OpenCode couldn't complete authorization.` / 脚注 `Close this window and try again from OpenCode.`
  - `renderDocument`：标题后缀 ` · OpenCode`
  - `renderCard`：logo 位置的 `WORDMARK`（SVG）在设置了品牌名时换成纯文字 `<span class="brand-name">…</span>`
- 只替换这些**固定文案**里的 “OpenCode”，不对整段 HTML 做全局替换，所以名字里恰好含 “OpenCode” 的 MCP 不会被误改。品牌名一律转义。
- 钩子的值从“对象”变成“字符串”：`globalThis[Symbol.for("bv-agent.oauthPage")]`。
- 网关侧：`src/oauth-page.ts` 只保留 `OAUTH_PAGE_HOOK` 和 `installOauthPageBrand(brand)`；`src/config.ts` 加 `OAUTH_PAGE_BRAND`；`src/server.ts` 启动时调用；删除 `docs/oauth-page.example.json`。
- 测试：默认输出的 5 个 SHA-256 不变；新增品牌名生效（标题、成功页、失败页、无 provider 的变体、转义、不误改 provider）、`config.test.ts` 的 `OAUTH_PAGE_BRAND` 用例。
- 补丁要重新生成：`pnpm patch @opencode/core@2.4.3 --ignore-existing`，从原始包重新改，再 `patch-commit` 覆盖旧补丁。
- ADR 0005、`CONTEXT.md` 同步简化。

**需要用户知道的取舍：** logo 位置在设置品牌名后显示为品牌名文字（不是图片）；要换成图片 logo 的话需要另加配置，这次不做。

## Task 1: 仓库切到 pnpm 8.15.9 和 SDK 2.4.3

**Files:**

- Modify: `package.json`
- Modify: `pnpm-lock.yaml`（重新生成，lockfileVersion 9.0 变成 6.0）
- 不改：`pnpm-workspace.yaml`（pnpm 8 只读其中的 `packages`，`allowBuilds` 会被忽略，8.x 默认允许构建脚本，不影响）

**Interfaces:**

- Produces: `@opencode/sdk` 精确为 `2.4.3`；`packageManager: "pnpm@8.15.9"`；lockfile v6

**Checks:**

- `pnpm typecheck`（根目录和 `playground/`）
- `pnpm test`

- [ ] **Step 1: 停掉占用 `node_modules` 的服务并确认工具版本**

结束监听 3232、4400、5173、9100 的进程树：

```powershell
foreach ($p in 3232,4400,5173,9100) { Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /T /F /PID $_.OwningProcess | Out-Null } }
pnpm --version
```

Expected: 端口都不再监听；`pnpm --version` 输出 `8.15.9`。不是 8.15.9 就**停下**，不要继续。

- [ ] **Step 2: 修改 `package.json`**

`dependencies` 里把 `"@opencode/sdk": "^2.4.1"` 改为 `"@opencode/sdk": "2.4.3"`，并在顶层加：

```json
  "packageManager": "pnpm@8.15.9",
```

Expected: `git diff package.json` 只有这两处变化。

- [ ] **Step 3: 清掉旧的安装并重新生成 lockfile**

`node_modules` 里有超长路径，`Remove-Item` 删不干净，要用 `cmd` 的 `\\?\` 前缀：

```powershell
foreach ($d in "node_modules", "playground\node_modules") {
  $p = "\\?\$PWD\$d"
  if (Test-Path $d) { cmd /c "rmdir /s /q `"$p`"" }
}
Remove-Item pnpm-lock.yaml -Force
pnpm install
```

Expected: 退出码 0；`Get-Content pnpm-lock.yaml -TotalCount 1` 输出 `lockfileVersion: '6.0'`；安装输出里能看到 `@opencode/sdk 2.4.3`；`Test-Path node_modules` 为 True 且目录里没有旧的 `@opencode+core@2.4.1*`：

```powershell
Get-ChildItem node_modules\.pnpm -Directory -Filter '@opencode+core*' | ForEach-Object { $_.Name.Substring(0, 28) }
```

应只列出两个 `@opencode+core@2.4.3_@ai-sdk`（两份 peer 变体）。

- [ ] **Step 4: 确认版本变化在预期之内**

```powershell
rg -n "^  /(vite|rolldown|@opencode/sdk|@opencode/core|@types/body-parser|react)@" pnpm-lock.yaml
```

Expected（已在临时目录演练过）：`@opencode/*` 家族为 2.4.3；`vite` 8.4.0、`rolldown` 1.3.4（原为 8.3.8、1.2.19）；`@types/body-parser` 2.2.0（原为 1.19.6，主版本变化）；`react` 仍是 19.3.1。整体约 53 个包的版本有变化，其余是补丁级升级。

- [ ] **Step 5: 回归检查**

```powershell
pnpm typecheck
pnpm test
Set-Location playground; pnpm typecheck; Set-Location ..
```

Expected: 类型检查无错误；测试 259 通过、6 跳过（与切换前一致）。**如果失败**：把失败原因和对应的依赖变化（重点看 `@types/body-parser` 2.x 和 SDK 2.4.3）原样报告，计划暂停，等用户决定是修代码还是改变依赖策略。

## Task 2: 网关侧的配置模块

**Files:**

- Create: `src/oauth-page.ts`
- Create: `docs/oauth-page.example.json`
- Create: `src/oauth-page.test.ts`
- Modify: `src/config.ts:6-17`
- Modify: `src/config.test.ts`
- Modify: `src/server.ts:15-17`

**Interfaces:**

- Produces:
  - `OAUTH_PAGE_HOOK: symbol`（`Symbol.for("bv-agent.oauthPage")`）
  - `type OauthPageConfig`
  - `loadOauthPageConfig(path: string | undefined): OauthPageConfig | undefined`
  - `installOauthPage(config: OauthPageConfig | undefined): void`
  - `Config.OAUTH_PAGE_CONFIG?: string`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/oauth-page.test.ts src/config.test.ts`

- [ ] **Step 1: 写失败的测试（加载与校验）**

创建 `src/oauth-page.test.ts`（页面渲染的测试在 Task 3 往同一文件追加）：

```ts
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installOauthPage, loadOauthPageConfig, OAUTH_PAGE_HOOK } from "./oauth-page.ts";

afterEach(() => installOauthPage(undefined));

const write = async (content: string) => {
  const dir = await mkdtemp(join(tmpdir(), "oauth-page-"));
  const path = join(dir, "page.json");
  await writeFile(path, content);
  return path;
};

describe("loadOauthPageConfig", () => {
  it("returns undefined when no file is configured", () => {
    expect(loadOauthPageConfig(undefined)).toBeUndefined();
  });

  it("parses a valid file, including one with a BOM", async () => {
    const value = { lang: "zh-CN", autoCloseMs: false, success: { headline: "ok" }, cssVars: { light: { "--oc-bg": "#fff" } } };
    const path = await write("\uFEFF" + JSON.stringify(value));
    expect(loadOauthPageConfig(path)).toEqual(value);
  });

  it("accepts the shipped example", () => {
    const example = fileURLToPath(new URL("../docs/oauth-page.example.json", import.meta.url));
    expect(loadOauthPageConfig(example)).toBeDefined();
  });

  it.each([
    ["an unknown key", { nope: 1 }],
    ["an unknown text key", { success: { nope: "x" } }],
    ["a css variable without the -- prefix", { cssVars: { light: { bg: "#fff" } } }],
    ["a css value that can break out of the rule", { cssVars: { dark: { "--oc-bg": "red;}</style>" } } }],
    ["a negative delay", { autoCloseMs: -1 }],
    ["a malformed language tag", { lang: 'zh_CN"' }],
  ])("rejects %s", async (_name, value) => {
    const path = await write(JSON.stringify(value));
    expect(() => loadOauthPageConfig(path)).toThrow(/OAUTH_PAGE_CONFIG/);
  });

  it("fails on a missing file and on invalid JSON", async () => {
    expect(() => loadOauthPageConfig(join(tmpdir(), "no-such-oauth-page.json"))).toThrow();
    const broken = await write("{");
    expect(() => loadOauthPageConfig(broken)).toThrow();
  });
});

describe("installOauthPage", () => {
  it("sets and clears the global hook the patched SDK reads", () => {
    installOauthPage({ lang: "fr" });
    expect((globalThis as Record<symbol, unknown>)[OAUTH_PAGE_HOOK]).toEqual({ lang: "fr" });
    installOauthPage(undefined);
    expect((globalThis as Record<symbol, unknown>)[OAUTH_PAGE_HOOK]).toBeUndefined();
  });
});
```

在 `src/config.test.ts` 的 `describe("loadConfig", …)` 里追加：

```ts
  it("treats OAUTH_PAGE_CONFIG as optional", () => {
    expect(loadConfig(valid).OAUTH_PAGE_CONFIG).toBeUndefined();
    expect(loadConfig({ ...valid, OAUTH_PAGE_CONFIG: "/etc/oauth-page.json" }).OAUTH_PAGE_CONFIG).toBe("/etc/oauth-page.json");
  });
```

Expected: 红。`./oauth-page.ts` 不存在，`src/oauth-page.test.ts` 整个文件报模块找不到；`config.test.ts` 的新用例失败（`OAUTH_PAGE_CONFIG` 被 zod 丢弃，是 `undefined`）。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/oauth-page.test.ts src/config.test.ts
```

Expected: 上述两处失败，`config.test.ts` 的原有用例保持通过。

- [ ] **Step 3: 最小实现**

创建 `src/oauth-page.ts`：

```ts
import { readFileSync } from "node:fs";
import { z } from "zod";

/** The hook the patched @opencode/core reads when it renders the authorization result page. */
export const OAUTH_PAGE_HOOK = Symbol.for("bv-agent.oauthPage");

const cssVars = z.record(z.string().regex(/^--[a-z][a-z0-9-]*$/), z.string().regex(/^[^;{}<>]*$/));
const text = z
  .object({
    title: z.string().optional(),
    headline: z.string().optional(),
    message: z.string().optional(),
    footnote: z.string().optional(),
  })
  .strict();

const OauthPageConfig = z
  .object({
    lang: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/).optional(),
    titleSuffix: z.string().optional(),
    brandHtml: z.string().optional(),
    autoCloseMs: z.union([z.literal(false), z.number().int().min(0)]).optional(),
    cssVars: z.object({ light: cssVars.optional(), dark: cssVars.optional() }).strict().optional(),
    success: text.optional(),
    error: text.optional(),
  })
  .strict();

export type OauthPageConfig = z.infer<typeof OauthPageConfig>;

export function loadOauthPageConfig(path: string | undefined): OauthPageConfig | undefined {
  if (!path) return undefined;
  const raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as unknown;
  const parsed = OauthPageConfig.safeParse(raw);
  if (!parsed.success) throw new Error(`OAUTH_PAGE_CONFIG ${path} is invalid:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function installOauthPage(config: OauthPageConfig | undefined) {
  (globalThis as Record<symbol, unknown>)[OAUTH_PAGE_HOOK] = config;
}
```

创建 `docs/oauth-page.example.json`（用 write 工具写，保证 UTF-8 且无 BOM）：

```json
{
  "lang": "zh-CN",
  "titleSuffix": "OneSource Connect",
  "brandHtml": "<strong style=\"font-size:1.25rem\">OneSource Connect</strong>",
  "autoCloseMs": 2500,
  "cssVars": {
    "light": { "--oc-bg": "#f5f7fb", "--oc-success": "#1a7f37" },
    "dark": { "--oc-bg": "#0d1117" }
  },
  "success": {
    "title": "授权成功",
    "headline": "授权成功",
    "message": "OneSource Connect 已连接到 {provider}。",
    "footnote": "你可以关闭此窗口。"
  },
  "error": {
    "title": "授权失败",
    "headline": "授权失败",
    "message": "OneSource Connect 无法完成与 {provider} 的连接。",
    "footnote": "请关闭此窗口后回到 OneSource Connect 重试。"
  }
}
```

`src/config.ts` 的 `schema` 里加一行（`ATTACHMENT_MAX_COUNT` 之后）：

```ts
    OAUTH_PAGE_CONFIG: z.string().min(1).optional(),
```

`src/server.ts`：在 `import { attachmentLimits } …` 之后加 `import { installOauthPage, loadOauthPageConfig } from "./oauth-page.ts";`，并在 `const config = loadConfig();` 之后加：

```ts
installOauthPage(loadOauthPageConfig(config.OAUTH_PAGE_CONFIG));
```

Expected: 配置无效时进程在启动阶段抛错退出，不会带着错误配置运行。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/oauth-page.test.ts src/config.test.ts
pnpm typecheck
```

Expected: 通过。

## Task 3: 先立“默认输出不变”和“补丁生效”的测试

**Files:**

- Modify: `src/oauth-page.test.ts`（追加）

**Interfaces:**

- Consumes: Task 2 的 `installOauthPage`；SDK 的 `@opencode/core/dist/oauth/page.js`（导出 `success(options?)`、`error(detail, options?)`）
- Produces: 补丁生效与否的回归测试；Task 4 完成前，“应用配置”的用例是红的

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/oauth-page.test.ts`

- [ ] **Step 1: 追加测试**

在 `src/oauth-page.test.ts` 顶部的导入里补充：

```ts
import { createHash } from "node:crypto";
import { findPackageJSON } from "node:module";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
```

在文件末尾追加（哈希是 SDK 默认页面的 SHA-256；已验证 2.4.1 与 2.4.3 的默认输出完全一致）：

```ts
const sha = (html: string) => createHash("sha256").update(html).digest("hex");

// @opencode/core is not resolvable from the repo root under pnpm, so find it through the SDK that depends on it.
const corePackage = findPackageJSON("@opencode/core", import.meta.resolve("@opencode/sdk"))!;
const page = (await import(pathToFileURL(join(dirname(corePackage), "dist", "oauth", "page.js")).href)) as {
  success: (options?: { provider?: string; autoClose?: boolean }) => string;
  error: (detail: string, options?: { provider?: string }) => string;
};

const STOCK = {
  success: "7b8391089b5b1e1b33e48388e6ec90183e4040c850644755a3da7787208307d4",
  successNoProvider: "572ff525f9eb4a2e132e3f5d69c313c5baaf6a1ed8dab92a4506c6dfe09f50c9",
  successNoAutoClose: "c734bc84024011dc228b5c116fc2c67f1daff19695d438afe83005ad94423fc9",
  error: "3b502aad38498f41080ea04ff0c4616cc8730343cdba9d26a735321dc1f1e8be",
  errorNoProvider: "259d7d0d8e36bd2cd2d8b44b8ccf1bf1c8a20fa5c62034329a89d677315a41e8",
};

describe("the SDK authorization result page", () => {
  it("renders the stock page byte for byte when nothing is configured", () => {
    expect(sha(page.success({ provider: "osc" }))).toBe(STOCK.success);
    expect(sha(page.success())).toBe(STOCK.successNoProvider);
    expect(sha(page.success({ provider: "osc", autoClose: false }))).toBe(STOCK.successNoAutoClose);
    expect(sha(page.error("boom", { provider: "osc" }))).toBe(STOCK.error);
    expect(sha(page.error("boom"))).toBe(STOCK.errorNoProvider);
  });

  it("applies the configured text, brand, language, title suffix, colors and auto-close delay", () => {
    installOauthPage({
      lang: "zh-CN",
      titleSuffix: "OneSource Connect",
      brandHtml: '<span id="brand">OSC</span>',
      autoCloseMs: 5000,
      cssVars: { light: { "--oc-bg": "#eef" }, dark: { "--oc-bg": "#112" } },
      success: { title: "授权成功", headline: "授权成功", message: "已连接到 {provider}。", footnote: "可以关闭此窗口。" },
    });

    const html = page.success({ provider: "<b>osc</b>" });

    expect(html).toContain('<html lang="zh-CN">');
    expect(html).toContain("<title>授权成功 · OneSource Connect</title>");
    expect(html).toContain('<div class="brand"><span id="brand">OSC</span></div>');
    expect(html).toContain('id="oc-headline">授权成功</h1>');
    expect(html).toContain("已连接到 &lt;b&gt;osc&lt;/b&gt;。");
    expect(html).toContain("可以关闭此窗口。");
    expect(html).toContain(':root,:root[data-theme="light"]{--oc-bg:#eef;}');
    expect(html).toContain(':root[data-theme="dark"]{--oc-bg:#112;}');
    expect(html).toContain("},5000)");
    expect(html).not.toContain("OpenCode is now");
  });

  it("keeps the stock text for fields that are not configured, and can drop the title suffix", () => {
    installOauthPage({ lang: "fr", titleSuffix: "" });

    const html = page.success({ provider: "osc" });

    expect(html).toContain('<html lang="fr">');
    expect(html).toContain("<title>Authorization successful</title>");
    expect(html).toContain("OpenCode is now connected to osc.");
  });

  it("can turn auto-close off", () => {
    installOauthPage({ autoCloseMs: false });
    expect(page.success({ provider: "osc" })).not.toContain("<script>");
  });

  it("customizes the failure page and keeps the error detail escaped", () => {
    installOauthPage({ error: { headline: "授权失败", message: "无法连接到 {provider}。", footnote: "请关闭窗口后重试。" } });

    const html = page.error("<script>x</script>", { provider: "osc" });

    expect(html).toContain('id="oc-headline">授权失败</h1>');
    expect(html).toContain("无法连接到 osc。");
    expect(html).toContain("请关闭窗口后重试。");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>x");
  });
});
```

Expected: 对未打补丁的 SDK，“逐字节相同”那条已经绿（它锁定了现状）；其余四条红，原因是页面忽略了钩子。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/oauth-page.test.ts
```

Expected: 只有 `applies the configured…`、`keeps the stock text…`、`can turn auto-close off`、`customizes the failure page…` 失败；`renders the stock page byte for byte…` 与 Task 2 的用例通过。若“逐字节相同”那条红了，说明哈希与当前 SDK 不一致，**停下来**，重算哈希并向用户提出计划修订。

## Task 4: 生成并提交补丁

**Files:**

- Create: `.scratch/apply-page-patch.ps1`（临时脚本，被忽略，用完删除）
- Create: `patches/@opencode__core@2.4.3.patch`（由 `patch-commit` 生成）
- Modify: `package.json`（`patch-commit` 自动加 `pnpm.patchedDependencies`）
- Modify: `pnpm-lock.yaml`（自动更新，记录补丁哈希）

**Interfaces:**

- Consumes: Task 3 的回归测试；钩子约定 `globalThis[Symbol.for("bv-agent.oauthPage")]`
- Produces: 补丁后的 `success2` / `error2` / `renderCard` / `renderDocument`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/oauth-page.test.ts`

- [ ] **Step 1: 解出要补丁的包**

pnpm 8.15.9 遇到同一版本的两份 peer 变体会弹出交互选择（两项都是 2.4.3），要用管道给它一个回车：

```powershell
cmd /c "echo.| pnpm patch @opencode/core@2.4.3 --edit-dir $PWD\.scratch\core-patch"
```

Expected: 输出 `You can now edit the following folder: …\.scratch\core-patch`，且 `.scratch\core-patch\dist\chunks\space-yb20nhc3.js` 存在。仓库跟踪的文件不变。

- [ ] **Step 2: 应用代码改动**

用 write 工具创建 `.scratch/apply-page-patch.ps1`（脚本只含 ASCII；`·` 用字符码拼接，避免 Windows PowerShell 把文件当 ANSI 读；每处替换必须恰好匹配一次，否则抛错且不写文件）：

```powershell
$ErrorActionPreference = "Stop"
$dir = $args[0]
$file = Get-ChildItem (Join-Path $dir "dist\chunks") -Filter "*.js" | Where-Object { (Get-Content $_.FullName -Raw) -match [regex]::Escape("// src/oauth/page.ts") } | Select-Object -First 1
if (-not $file) { throw "page chunk not found" }
$src = [IO.File]::ReadAllText($file.FullName)
if ($src.Contains("`r")) { throw "unexpected CRLF in $($file.Name)" }
"patching $($file.Name)"

function Swap([string]$before, [string]$after) {
  $parts = $script:src.Split([string[]]@($before), [StringSplitOptions]::None)
  if ($parts.Count -ne 2) { throw "expected exactly one match, got $($parts.Count - 1): $($before.Substring(0, [Math]::Min(60, $before.Length)))" }
  $script:src = $parts[0] + $after + $parts[1]
}

Swap @'
function success2(options) {
  const provider = options?.provider;
  return renderDocument({
    title: "Authorization successful",
    body: renderCard({
      status: "success",
      headline: "Authorization successful",
      message: provider ? `OpenCode is now connected to ${escapeHtml(provider)}.` : "OpenCode is now authorized.",
      footnote: "You can close this window."
    }),
    script: options?.autoClose === false ? undefined : AUTO_CLOSE_SCRIPT
  });
}
'@ @'
// bv-agent: the authorization result page reads its customization from this hook (see docs/adr/0005).
var HOOK = Symbol.for("bv-agent.oauthPage");
var pageConfig = () => globalThis[HOOK] ?? {};
var template = (text, provider) => escapeHtml(text).replaceAll("{provider}", escapeHtml(provider ?? ""));
var autoClose = (custom) => custom.autoCloseMs === false ? undefined : custom.autoCloseMs === undefined ? AUTO_CLOSE_SCRIPT : AUTO_CLOSE_SCRIPT.replace("2500", String(custom.autoCloseMs));
var customStyles = (vars) => {
  const block = (entries) => Object.entries(entries ?? {}).map(([name, value]) => `${name}:${value};`).join("");
  const light = block(vars?.light);
  const dark = block(vars?.dark);
  return `${light ? `:root,:root[data-theme="light"]{${light}}` : ""}${dark ? `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${dark}}}:root[data-theme="dark"]{${dark}}` : ""}`;
};
function success2(options) {
  const provider = options?.provider;
  const custom = pageConfig();
  const text = custom.success ?? {};
  return renderDocument({
    title: text.title ?? "Authorization successful",
    body: renderCard({
      status: "success",
      headline: text.headline ?? "Authorization successful",
      message: text.message !== undefined ? template(text.message, provider) : provider ? `OpenCode is now connected to ${escapeHtml(provider)}.` : "OpenCode is now authorized.",
      footnote: text.footnote ?? "You can close this window."
    }),
    script: options?.autoClose === false ? undefined : autoClose(custom)
  });
}
'@

Swap @'
function error2(detail, options) {
  const provider = options?.provider;
  return renderDocument({
    title: "Authorization failed",
    body: renderCard({
      status: "error",
      headline: "Authorization failed",
      message: provider ? `OpenCode couldn't finish connecting to ${escapeHtml(provider)}.` : "OpenCode couldn't complete authorization.",
      detail,
      footnote: "Close this window and try again from OpenCode."
    })
  });
}
'@ @'
function error2(detail, options) {
  const provider = options?.provider;
  const text = pageConfig().error ?? {};
  return renderDocument({
    title: text.title ?? "Authorization failed",
    body: renderCard({
      status: "error",
      headline: text.headline ?? "Authorization failed",
      message: text.message !== undefined ? template(text.message, provider) : provider ? `OpenCode couldn't finish connecting to ${escapeHtml(provider)}.` : "OpenCode couldn't complete authorization.",
      detail,
      footnote: text.footnote ?? "Close this window and try again from OpenCode."
    })
  });
}
'@

Swap '      <div class="brand">${WORDMARK}</div>' '      <div class="brand">${pageConfig().brandHtml ?? WORDMARK}</div>'

Swap @'
function renderDocument(input) {
  return `<!doctype html>
<html lang="en">
'@ @'
function renderDocument(input) {
  const custom = pageConfig();
  const suffix = custom.titleSuffix ?? "OpenCode";
  return `<!doctype html>
<html lang="${escapeHtml(custom.lang ?? "en")}">
'@

$dot = [string][char]0x00B7
Swap ('<title>${escapeHtml(input.title)} ' + $dot + ' OpenCode</title>') ('<title>${escapeHtml(input.title)}${suffix ? ` ' + $dot + ' ${escapeHtml(suffix)}` : ""}</title>')
Swap '<style>${STYLES}</style>' '<style>${STYLES}${customStyles(custom.cssVars)}</style>'

[IO.File]::WriteAllText($file.FullName, $src, (New-Object Text.UTF8Encoding $false))
"done"
```

```powershell
powershell -NoProfile -File .scratch\apply-page-patch.ps1 "$PWD\.scratch\core-patch"
```

Expected: 输出 `patching space-yb20nhc3.js` 和 `done`。其余代码（`bootstrap2`、`STYLES`、图标等）一个字符都不动；钩子缺省时每个函数的输出与原来逐字节相同（默认值就是原来的字符串）。

- [ ] **Step 3: 提交补丁并重新安装**

```powershell
cmd /c "echo.| pnpm patch-commit $PWD\.scratch\core-patch"
```

Expected: 退出码 0，生成 `patches/@opencode__core@2.4.3.patch`；`package.json` 多出

```json
  "pnpm": {
    "patchedDependencies": {
      "@opencode/core@2.4.3": "patches/@opencode__core@2.4.3.patch"
    }
  }
```

`pnpm-lock.yaml` 顶部多出 `patchedDependencies` 段（含 `hash` 和 `path`），并自动重新安装。

- [ ] **Step 4: 确认两份 `@opencode/core` 都被补上了**

```powershell
rg --no-ignore -l -F 'bv-agent.oauthPage' node_modules/.pnpm -g '*.js'
```

Expected: 恰好列出**两个**路径，目录名都形如 `@opencode+core@2.4.3_patch_hash=…`。少于两个就**停下来**报告。

- [ ] **Step 5: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/oauth-page.test.ts
pnpm typecheck
git status --short
```

Expected: `src/oauth-page.test.ts` 全部通过（包括“逐字节相同”那条）；`git status` 里除了 Task 1、2 的改动，只多出 `patches/@opencode__core@2.4.3.patch`，`package.json`、`pnpm-lock.yaml` 的补丁登记。

- [ ] **Step 6: 清理解出目录和临时脚本**

```powershell
Remove-Item .scratch\core-patch -Recurse -Force
Remove-Item .scratch\apply-page-patch.ps1 -Force
```

## Task 5: 全量检查与真实验证

**Files:**

- 不改文件（验证产生的临时文件都在被忽略的 `.scratch/` 里）

**Checks:**

- `pnpm typecheck`
- `pnpm test`

- [ ] **Step 1: 全量检查**

```bash
pnpm typecheck
pnpm test
```

Expected: 无类型错误；全部通过（切换前基线 259 通过、6 跳过；本批新增约 17 个用例）。

- [ ] **Step 2: 浏览器里确认真实渲染**

CSS 覆盖、中文字体、深色模式要在真实浏览器里确认。先生成三个页面并起静态服务：

创建 `.scratch/oauth-page-preview/build.mts`：

```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { installOauthPage, loadOauthPageConfig } from "../../src/oauth-page.ts";

const corePackage = findPackageJSON("@opencode/core", import.meta.resolve("@opencode/sdk"))!;
const page = await import(pathToFileURL(join(dirname(corePackage), "dist", "oauth", "page.js")).href);
mkdirSync(".scratch/oauth-page-preview/out", { recursive: true });
writeFileSync(".scratch/oauth-page-preview/out/default.html", page.success({ provider: "osc" }));
installOauthPage(loadOauthPageConfig("docs/oauth-page.example.json"));
writeFileSync(".scratch/oauth-page-preview/out/custom.html", page.success({ provider: "osc" }));
writeFileSync(".scratch/oauth-page-preview/out/custom-error.html", page.error("连接超时", { provider: "osc" }));
```

```powershell
npx tsx .scratch/oauth-page-preview/build.mts
```

起静态服务（后台，`background: true`）：

```powershell
npx --yes http-server .scratch/oauth-page-preview/out -p 4601 -c-1 --silent
```

用 Playwright 工具依次打开 `http://127.0.0.1:4601/default.html`、`custom.html`、`custom-error.html`，各截一张图，并用 `browser_evaluate` 读取：

```js
() => ({
  lang: document.documentElement.lang,
  title: document.title,
  headline: document.getElementById("oc-headline").textContent,
  message: document.getElementById("oc-message").textContent,
  background: getComputedStyle(document.body).backgroundColor,
})
```

Expected:

- `default.html`：`lang` 为 `en`，标题为 `Authorization successful · OpenCode`，正文为 `OpenCode is now connected to osc.`，截图与你发的图一致（OpenCode logo、绿色对勾）。
- `custom.html`：`lang` 为 `zh-CN`，标题为 `授权成功 · OneSource Connect`，标题文字为 `授权成功`，正文为 `OneSource Connect 已连接到 osc。`，页面背景为 `rgb(245, 247, 251)`（浅色），logo 位置显示 `OneSource Connect` 文字，对勾仍是绿色。
- `custom-error.html`：标题文字为 `授权失败`，详情区显示 `连接超时`，图标是红色叉号。

验证完关闭静态服务，删除 `.scratch/oauth-page-preview`。

- [ ] **Step 3: 用真实网关走一次 MCP 授权，确认钩子和 SDK 2.4.3 在真实进程里都正常**

先启动示例 MCP 服务（`background: true`，在 `.scratch/example-remote-server` 下）：

```powershell
$env:AUTH_MODE="internal"; $env:PORT="3232"; npx tsx src/index.ts
```

再用 `docs/oauth-page.example.json` 启动网关（`background: true`，在仓库根目录）：

```powershell
$env:OAUTH_PAGE_CONFIG = (Resolve-Path docs/oauth-page.example.json).Path
$env:GATEWAY_URL="http://127.0.0.1:4400"; $env:DATA_DIR=".scratch/mcp-disable/data"; pnpm quickstart
```

然后：

1. `POST /mcp` 添加个人 MCP `pageprobe`，地址 `http://localhost:3232/mcp`，`oauth: true`。
2. `POST /mcp/pageprobe/authorize` 取授权地址，用 Playwright 打开，依次点 `Continue to Authentication` 和 `Complete Authentication`。
3. 浏览器会跳到 SDK 在 `127.0.0.1` 本地开的回调地址，读取页面内容。

Expected: 页面是定制版：标题 `授权成功 · OneSource Connect`，正文 `OneSource Connect 已连接到 pageprobe。`；轮询 `GET /mcp/pageprobe/authorize/:attemptID` 返回 `complete`；`GET /mcp` 里 `pageprobe` 为 `authorized: true`、`status: connected`。再不带 `OAUTH_PAGE_CONFIG` 重启网关，用另一个名字（如 `pageprobe2`）重走一遍，页面应回到英文原版。两次授权都能完成，说明 SDK 2.4.3 下 MCP 授权流程没有回归。

- [ ] **Step 4: 配置无效时启动失败**

```powershell
Set-Content .scratch\bad-oauth-page.json '{"nope":1}'
$env:OAUTH_PAGE_CONFIG = (Resolve-Path .scratch\bad-oauth-page.json).Path
npx tsx src/server.ts 2>&1 | Select-Object -First 6
```

Expected: 进程立即退出，错误信息含 `OAUTH_PAGE_CONFIG` 和该文件路径（需要先带上 `BACKEND_ME_URL`、`PUBLIC_BASE_URL`、`MODEL_PROVIDER`、`MODEL_ID` 才能走到这一步，取值参考 `scripts/quickstart.ts`）。

- [ ] **Step 5: 清理**

删除 `pageprobe`、`pageprobe2` 两个 MCP（`DELETE /mcp/<name>`），删除 `.scratch/bad-oauth-page.json`，清掉 `OAUTH_PAGE_CONFIG` 环境变量，用不带该变量的方式重启网关和 playground，`git status --short` 只包含本计划涉及的文件。

## 已知风险与未验证

- **依赖整体漂移**：lockfile 从 v9 降到 v6 并重新生成，约 53 个包版本变化（`@opencode/*` 2.4.1 到 2.4.3、`vite` 8.3.8 到 8.4.0、`rolldown` 1.2.19 到 1.3.4、`@opentui/core` 0.9.4 到 0.9.9、`@types/body-parser` 1.19.6 到 2.2.0 等），已在临时目录演练过安装与打补丁，但真实代码的回归要靠 Task 1 Step 5 和 Task 5 Step 3 验证。
- **SDK 2.4.3 的行为变化**：我只确认了页面代码与 2.4.1 一致（默认输出哈希相同、chunk 只有一行 import 路径不同），其余模块（Integration OAuth、MCP 连接等）的差异没有逐行比对。
- **Dockerfile 不再可用**：它写死 pnpm 12.23.0、用 `--frozen-lockfile` 且不拷 `patches/`，与新的 lockfile v6 和补丁不匹配。用户确认 Docker 不存在，所以没有处理；以后要用时需要把 `PNPM_VERSION` 改成 8.15.9 并加 `COPY patches ./patches`。
- **补丁会随 SDK 升级失效**：补丁绑定 `@opencode/core@2.4.3` 里带哈希的 chunk 文件（`space-yb20nhc3.js`），测试会报错提醒，需要重新生成补丁（ADR 0005 记录了做法）。
- `brandHtml` 原样输出（部署者可信），配置文件的写权限等同于能在授权结果页里注入 HTML；文案类字段已转义，CSS 变量已限制字符。
- 配置是全局一份，不按用户或请求语言切换；`bootstrap` 页不覆盖。
- 生产环境里授权回调是否真的能打开这个页面，取决于 `redirect_uri` 是否能被用户浏览器访问到 SDK 的本地回调服务，这次没有涉及。
