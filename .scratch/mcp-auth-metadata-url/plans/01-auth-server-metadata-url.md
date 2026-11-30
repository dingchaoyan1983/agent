# 01: 个人 MCP 支持 `auth_server_metadata_url`

**Goal:** 添加个人 MCP 时可选填授权服务器元数据地址，让 SDK 跳过 OAuth 发现，从而接入 `https://app-dev.onesourceconnect.com/api/mcp` 这类元数据路径不规范的服务。

**Architecture:** 字段原样沿用 SDK `OAuthConfig` 的名字 `auth_server_metadata_url`。数据流：playground 表单 → `POST /mcp`（`McpAddBody`）→ `McpAccess.add` 校验并写入 `config.oauth` → `store.addUserMcpServer` 持久化 + `host.mcp.add`（之后每次 `prepare` 都用库里的同一份 config）。SDK 的 `configuredDiscovery` 读到该字段后直接请求这个地址，不再猜三个候选路径。网关不做任何 OAuth 逻辑。

**Tech Stack:** TypeScript、koa、zod、vitest、React（playground）。

**Spec:** 对话中已确认的 6 个决定（见 Global Constraints），诊断依据见 `docs/adr/0004-mcp-oauth-via-sdk-integration.md` 新增的一条。

**Ticket:** 无（口头需求：“按照你调查的改”）。

**Global Constraints:**

- 字段名固定为 `auth_server_metadata_url`（snake_case，和 SDK 同名），不转换。
- 校验：有值时必须是 `http`/`https` 的合法 URL；空字符串视为未填；`oauth: false` 同时带该字段返回 `"invalid"`（接口 400，沿用 `invalid name or url`）。不去请求该地址验证可达性。
- 不新增编辑已有 MCP 的能力；`GET /mcp` 返回结构不变，面板不展示该地址。
- 表单只在勾选「OAuth」时显示输入框。
- 不做“授权失败返回 SDK 错误文案”，另立一项。
- 不改全局 MCP（管理员用 `scripts/register-mcp.ts` 本来就能写）。
- `CONTEXT.md` 不改；ADR 0004 已追加一条（本计划开始前已完成）。
- 不擅自 commit：全部任务完成后先给用户 review。

**Checks:** `pnpm typecheck`；`pnpm test`（根目录，含 playground 测试）。

## Task 1: `McpAccess.add` 接受并校验字段

**Files:**

- Modify: `src/mcp.ts:199-209`
- Test: `src/mcp.test.ts`（紧跟第 107 行 `adds a personal MCP…` 用例之后）

**Interfaces:**

- Consumes: `deps.store.addUserMcpServer`、`deps.host.mcp.add`（不变）
- Produces: `add(userId, input: { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string })`，返回值仍是 `"ok" | "invalid" | "exists"`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/mcp.test.ts`

- [ ] **Step 1: 写失败的测试**

在 `src/mcp.test.ts` 的 `adds a personal MCP and rejects duplicates and invalid input` 用例之后加（`make`、`storeStub`、`createFakeHost` 的用法与上一个用例一致）：

```ts
  it("stores auth_server_metadata_url in the oauth config and rejects bad combinations", async () => {
    const fake = createFakeHost();
    const added: unknown[] = [];
    const mcp = make(
      fake,
      storeStub({
        listUserMcpServers: () => [],
        addUserMcpServer: (_userId: string, value: unknown) => {
          added.push(value);
        },
      }),
    );
    const base = { name: "mine", url: "http://a", oauth: true };

    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "ftp://m" })).toBe("invalid");
    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "not a url" })).toBe("invalid");
    expect(await mcp.add("alice", { ...base, oauth: false, auth_server_metadata_url: "http://m" })).toBe("invalid");
    expect(added).toEqual([]);

    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "http://m/.well-known/x" })).toBe("ok");
    const config = { type: "remote", url: "http://a", oauth: { auth_server_metadata_url: "http://m/.well-known/x" } };
    expect(added).toEqual([{ name: "mine", config }]);
    expect(fake.log.mcpAdds).toEqual([{ directory: "/ws", server: "mine", config }]);
  });
```

Expected: 新用例红，原因是现在 `add` 不识别该字段（TS 类型报错，或 `invalid` 的断言不成立、`config.oauth` 仍是 `{}`）。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/mcp.test.ts
```

Expected: 仅新用例失败，其余用例保持通过。若 `directory` 不是 `/ws`，按同文件上一个用例里 `make` 返回的目录调整断言再重跑，直到红的原因确实是字段未实现。

- [ ] **Step 3: 最小实现**

把 `src/mcp.ts` 的 `add` 改成（同时把 URL 判断抽成一个文件内的小函数，复用于两个地址）：

```ts
const isHttpUrl = (value: string) =>
  URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol);
```

放在 `createMcpAccess` 之前的模块级。然后：

```ts
    async add(
      userId: string,
      input: { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string },
    ) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(input.name)) return "invalid" as const;
      if (!isHttpUrl(input.url)) return "invalid" as const;
      const metadataUrl = input.auth_server_metadata_url;
      if (metadataUrl !== undefined && (!input.oauth || !isHttpUrl(metadataUrl))) return "invalid" as const;
      if (viewFor(userId).personal.has(input.name)) return "exists" as const;

      const config = {
        type: "remote" as const,
        url: input.url,
        ...(input.oauth
          ? { oauth: metadataUrl ? { auth_server_metadata_url: metadataUrl } : {} }
          : { oauth: false }),
      };
```

其余（`store.addUserMcpServer`、`host.mcp.add`/`connect`）保持不变。

Expected: 实现只改校验与 `config.oauth`，不改其它行为。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/mcp.test.ts
pnpm typecheck
```

Expected: 全部通过；`mcp.test.ts` 中原有的“invalid / ok / exists”断言不受影响。

## Task 2: `POST /mcp` 接受并透传字段

**Files:**

- Modify: `src/app.ts:21-25`（`McpAddBody`）
- Test: `src/app.test.ts`（紧跟第 140-155 行那个 MCP 添加用例）

**Interfaces:**

- Consumes: Task 1 的 `add(userId, input)`
- Produces: 请求体可带 `auth_server_metadata_url?: string`；空字符串转成 `undefined`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run src/app.test.ts`

- [ ] **Step 1: 写失败的测试**

仿照上方第 146-154 行的写法，在该用例之后加：

```ts
  it("passes auth_server_metadata_url through and treats an empty one as absent", async () => {
    const calls: unknown[] = [];
    const mcp = {
      list: async () => [],
      add: async (_userId: string, input: unknown) => {
        calls.push(input);
        return "ok" as const;
      },
    };
    await withServer(createApp(deps({ mcp } as any)), async (base) => {
      const post = (body: unknown) =>
        fetch(`${base}/mcp`, {
          method: "POST",
          headers: { cookie: "admin-token=good", "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      expect((await post({ name: "a", url: "http://a", auth_server_metadata_url: "http://m" })).status).toBe(201);
      expect((await post({ name: "b", url: "http://b", auth_server_metadata_url: "" })).status).toBe(201);
      expect(calls).toEqual([
        { name: "a", url: "http://a", oauth: true, auth_server_metadata_url: "http://m" },
        { name: "b", url: "http://b", oauth: true },
      ]);
    });
  });
```

Expected: 新用例红：现在 zod 会丢掉未知字段，第一条调用里没有 `auth_server_metadata_url`。

- [ ] **Step 2: 跑聚焦测试确认红**

```bash
pnpm vitest run src/app.test.ts
```

Expected: 仅新用例失败。

- [ ] **Step 3: 最小实现**

```ts
const McpAddBody = z.object({
  name: z.string().min(1),
  url: z.string().min(1),
  oauth: z.boolean().default(true),
  auth_server_metadata_url: z
    .string()
    .optional()
    .transform((value) => value || undefined),
});
```

Expected: 空字符串变成 `undefined`；`toEqual` 对值为 `undefined` 的键视为相等，所以第二条调用的期望值里不用写该键。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run src/app.test.ts
pnpm typecheck
```

Expected: 全部通过，包括原先断言 `{ name: "mine", url: "http://a", oauth: true }` 的用例。

## Task 3: playground 表单与 API 客户端

**Files:**

- Modify: `playground/src/core/api.ts:77`
- Modify: `playground/src/App.tsx:52`、`:129-138`、`:383-390`
- Test: `playground/src/core/api.test.ts`（紧跟第 224-234 行 `addMcp` 的 describe）

**Interfaces:**

- Consumes: Task 2 的请求体字段
- Produces: `addMcp(input: { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string })`

**Checks:**

- `pnpm typecheck`
- `pnpm vitest run playground/src/core/api.test.ts`

- [ ] **Step 1: 写失败的测试**

在 `describe("addMcp", …)` 内追加：

```ts
  it("includes auth_server_metadata_url when given", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = String(init.body);
      return new Response(null, { status: 201 });
    });
    await addMcp({ name: "mine", url: "http://a", oauth: true, auth_server_metadata_url: "http://m" });
    expect(body).toBe('{"name":"mine","url":"http://a","oauth":true,"auth_server_metadata_url":"http://m"}');
  });
```

Expected: 红，原因是 `addMcp` 的入参类型不含该字段（`pnpm typecheck` 报错；vitest 本身不做类型检查，测试会因为 `JSON.stringify` 恰好带上字段而通过，所以以 typecheck 的失败作为红）。

- [ ] **Step 2: 确认红**

```bash
pnpm typecheck
```

Expected: 报 `auth_server_metadata_url` 不在入参类型里。

- [ ] **Step 3: 最小实现**

`playground/src/core/api.ts`：

```ts
export async function addMcp(input: {
  name: string;
  url: string;
  oauth: boolean;
  auth_server_metadata_url?: string;
}): Promise<void> {
```

`playground/src/App.tsx`：草稿初始值与重置处都加字段（第 52 行、第 133 行）：

```ts
const [draft, setDraft] = useState({ name: "", url: "", oauth: true, auth_server_metadata_url: "" });
```

```ts
      setDraft({ name: "", url: "", oauth: true, auth_server_metadata_url: "" });
```

`saveMcp`（第 129-131 行）改为：

```ts
  const saveMcp = async () => {
    try {
      const { auth_server_metadata_url: metadataUrl, ...rest } = draft;
      const trimmed = metadataUrl.trim();
      await addMcp(draft.oauth && trimmed ? { ...rest, auth_server_metadata_url: trimmed } : rest);
```

表单：在「OAuth」那个 `<label>…</label>`（第 383-390 行）后面、「保存」按钮之前加：

```tsx
              {draft.oauth && (
                <input
                  value={draft.auth_server_metadata_url}
                  onChange={(e) => setDraft({ ...draft, auth_server_metadata_url: e.target.value })}
                  placeholder="授权服务器元数据地址（可选）"
                />
              )}
```

Expected: 取消勾选 OAuth 时，即使输入框里有残留文字也不会发送该字段。

- [ ] **Step 4: 跑聚焦测试和类型检查**

```bash
pnpm vitest run playground/src/core/api.test.ts
pnpm typecheck
```

Expected: 全部通过。

浏览器验证：跳过。`App.tsx` 没有组件测试可补，改动只是一个按 `draft.oauth` 条件渲染的输入框；真正有风险的“字段是否到达 SDK 并让授权成功”由 Task 4 的真实服务验证覆盖。

## Task 4: 全量测试与真实服务验证

**Files:**

- 不改文件。

**Interfaces:**

- Consumes: Task 1 到 3

**Checks:**

- `pnpm typecheck`
- `pnpm test`

- [ ] **Step 1: 全量检查**

```bash
pnpm typecheck
pnpm test
```

Expected: typecheck 无错误；测试全部通过（改动前基线是 250 通过、6 跳过，新增 3 个用例后应为 253 通过、6 跳过）。

- [ ] **Step 2: 重启网关使新代码生效**

网关（4400）当前是旧代码，先结束监听 4400 与 5174 的进程树，再按原方式启动：

```powershell
Get-NetTCPConnection -LocalPort 4400,5174 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /T /F /PID $_.OwningProcess }
```

```powershell
$env:GATEWAY_URL="http://127.0.0.1:4400"; $env:DATA_DIR=".scratch/mcp-disable/data"; pnpm quickstart
```

（第二条用 `background: true` 在仓库根目录运行；示例 MCP 服务 3232 不受影响，不用重启。）

Expected: `GET http://127.0.0.1:4400/mcp` 带 `Cookie: admin-token=dev-token` 返回 200。

- [ ] **Step 3: 对照实验，再用真实 OSC 验证**

```powershell
$h = @("-H","Cookie: admin-token=dev-token","-H","Content-Type: application/json")
# 对照：不带字段，应仍是 500
curl.exe -s -o NUL -w "ADD ctrl -> %{http_code}`n" -X POST @h -d '{\"name\":\"osc-ctrl\",\"url\":\"https://app-dev.onesourceconnect.com/api/mcp\",\"oauth\":true}' http://127.0.0.1:4400/mcp
curl.exe -s -o NUL -w "AUTHORIZE ctrl -> %{http_code}`n" -X POST @h http://127.0.0.1:4400/mcp/osc-ctrl/authorize
# 实验：带字段
curl.exe -s -o NUL -w "ADD fix -> %{http_code}`n" -X POST @h -d '{\"name\":\"osc-fix\",\"url\":\"https://app-dev.onesourceconnect.com/api/mcp\",\"oauth\":true,\"auth_server_metadata_url\":\"https://app-dev.onesourceconnect.com/api/auth/.well-known/oauth-authorization-server\"}' http://127.0.0.1:4400/mcp
curl.exe -s -w "`nAUTHORIZE fix -> %{http_code}`n" -X POST @h http://127.0.0.1:4400/mcp/osc-fix/authorize
# 非法组合
curl.exe -s -w "`nADD bad -> %{http_code}`n" -X POST @h -d '{\"name\":\"osc-bad\",\"url\":\"https://a.example/mcp\",\"oauth\":false,\"auth_server_metadata_url\":\"https://m.example\"}' http://127.0.0.1:4400/mcp
```

Expected: `AUTHORIZE ctrl -> 500`；`ADD fix -> 201`，`AUTHORIZE fix -> 200`，返回 JSON 的 `url` 以 `https://app-dev.onesourceconnect.com/user/mcp/authorize?` 开头；`ADD bad -> 400`。输出里的 `client_id`、`state`、`code_challenge` 一律用 `<REDACTED>` 替换后再给用户看。

若 `AUTHORIZE fix` 不是 200：先看网关日志的 `authorization setup failed` 错误，不要猜；把错误原样报告，计划暂停，等用户决定是否修订。

- [ ] **Step 4: 清理测试数据**

```powershell
foreach ($n in "osc-ctrl","osc-fix") { curl.exe -s -o NUL -w "DELETE $n -> %{http_code}`n" -X DELETE -H "Cookie: admin-token=dev-token" http://127.0.0.1:4400/mcp/$n }
git status --short
```

Expected: 两个删除均返回 204；`git status` 只出现：`docs/adr/0004-…md`、`src/app.ts`、`src/app.test.ts`、`src/mcp.ts`、`src/mcp.test.ts`、`playground/src/core/api.ts`、`playground/src/core/api.test.ts`、`playground/src/App.tsx`，加上之前遗留的 `playground/src/App.tsx`（授权弹窗修复，同一文件）、`docs/research/restrict-agent-scope.md` 与非我所改的 `.gitignore`。

## 提交（不属于任务，仅记录）

按约定，完成后先给用户 review，批准后再提交。提交需注意：`App.tsx` 里同时有“授权弹窗修复”和本次表单改动，两者建议拆成两个提交；`.gitignore` 的改动不是我做的，不要带入。

## 已知风险与未验证

- 只验证到“授权接口返回 200 并给出 OSC 授权页地址”，没有走完 OSC 的授权页、客户端注册（`/api/auth/oauth/register`）和换 token。
- 个人 MCP 的 Integration id 是 `mcp_<hash(name,url)>`，不含 `oauth` 配置；同名同 URL 的 MCP 如果以前不带该字段添加过，删除后重新添加会沿用同一个 Integration。`osc` 目前未授权，不受影响。
- 若 SDK 升级后 `OAuthConfig` 字段改名，需同步修改（ADR 0004 已提示升级时复核）。
