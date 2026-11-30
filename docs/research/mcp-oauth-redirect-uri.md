# MCP OAuth 的 redirect URI 如何生成：服务端部署到域名时怎么办

- 研究问题：bv-agent 部署在有对外域名的服务器上，`sdk.integration.oauth.connect` 发起 MCP 授权时，redirect URI 由谁决定，能否变成部署域名。
- 版本基线：`@opencode/sdk@2.4.3`。MCP OAuth 实现在传递依赖 `@opencode/core@2.4.3`（含仓库补丁 `patches/@opencode__core@2.4.3.patch`，该补丁只改 `space-yb20nhc3.js`，即授权结果页，与 redirect 无关）。
- 标记：【已验证】= 读过源码、类型定义或文档原文；【推断】= 由代码推出，未运行；【未验证】= 未读或未能访问。
- 本研究未启动 OpenCode 服务，未发起 OAuth，未读取 `.env` 与 `data/`。唯一的外部请求是对目标 MCP 服务做的只读 GET/未授权 POST（取 `WWW-Authenticate` 与元数据，见第 5 节）。
- 来源缩写见文末「来源」。行号均指本机已安装文件。

## 摘要

**一句话：** 2.4.3 的 redirect URI 完全由 `oauth.redirect_uri` 与回环地址硬编码规则决定，SDK 不读部署域名、`Host` 头或环境变量。不配置时恒为 `http://127.0.0.1|localhost:<端口>/callback`；要变成域名，必须在 MCP server 的 `oauth` 配置里显式写 `redirect_uri`。设成域名后，SDK 本地 127.0.0.1 监听收不到浏览器回调，网关需要自己接住回调并调用 `integration.oauth.complete({ code: <完整回调 URL> })`。【已验证】C1 L514–526、L443、L478–487

| 场景 | redirect URI | 本地监听 | code 怎么回到 SDK | 注册方式 |
|---|---|---|---|---|
| 默认（不配 `oauth.redirect_uri`） | 注册两条：`http://127.0.0.1:<port>/callback` 与 `http://localhost:<port>/callback`；授权请求用 127.0.0.1（回调若以 `localhost` Host 到达则改用 localhost） | `127.0.0.1:<port>`，端口随机或沿用旧注册端口 | 浏览器直接打到本地监听；服务器部署时浏览器够不到，只能粘贴 URL | CIMD（若 AS 支持）否则 DCR；DCR 会带回环 `redirect_uris` |
| `oauth.redirect_uri = "https://gw.example.com/p/cb"` | 注册并使用恰好这一条 | 仍起，`127.0.0.1`、端口见第 3 节，路径 = `/p/cb`；浏览器不会打到它 | 网关路由接住回调，调 `complete({ code: 完整 URL })`（`submit` 路径）；或反向代理转发到本地监听（要固定 `callback_port`） | 禁用 CIMD；DCR 或静态 `client_id` |
| 自定义 scheme `redirect_uri`（如 `com.x.app:/cb`） | 同上，原样使用 | 同上 | 浏览器无法打开，用户复制地址栏 URL 粘贴 → `complete` | 同上 |

- 最大的未决点：目标 AS 的 DCR 能否接受 `https://gw.example.com/...` 且后续授权/换 token 一路通。SDK 侧已确认会发出该值，但未实际注册（见第 7 节）。

## 1. 默认 redirect URI 的完整生成规则

结论：scheme、host 写死；port 来自配置/旧注册/系统分配；path 来自 `redirect_uri` 的 pathname，缺省 `/callback`。没有任何读取部署域名、`Host` 头、环境变量的代码。

| 组成 | 来源 | 证据 |
|---|---|---|
| scheme | 写死 `http`（`loopback` 模板字符串） | 【已验证】C1 L514 |
| host | 写死 `127.0.0.1` 与 `localhost` 两条都注册；授权请求先用 `127.0.0.1`，仅当回调请求的 `Host` 头为 `localhost:<port>` 时 `reached` 改成 `localhost`（用于后续换 token 的 `redirect_uri`） | 【已验证】C1 L515、L518、L526、L566–567 |
| port | `oauth.callback_port` ?? `oauth.redirect_uri` 的端口 ?? 已注册客户端里 `127.0.0.1`+同路径的端口 ?? `0`（系统随机）。复用端口绑定失败时回落到 `0`；`callback_port`/`redirect_uri` 端口被占用则直接失败 | 【已验证】C1 L478、L485–487、L325–328 |
| path | `oauth.redirect_uri` 的 `pathname`，否则 `"/callback"` | 【已验证】C1 L443 |
| 监听地址 | 固定 `127.0.0.1` | 【已验证】C1 L481 |

补充：

- `oauth.redirect_uri` 有值时，`registered = [oauth.redirect_uri]`，授权请求与换 token 请求用的 `redirect_uri` 都是 `oauth.redirect_uri` 原样字符串（`redirect.url()` 的第一个分支）。【已验证】C1 L515、L526；M1 L1219、L1398
- 整份 `oauth.js` 没有 `process.env`、`Host` 头参与 URI 构造（读了全文 603 行；其引用的 `@modelcontextprotocol/client` 只用 `redirectUrl` 与 `state`，见 M1 L822–827、L1205–1220）。【已验证】
- 旧版（V1）配置 schema 的描述写着默认端口 `19876`、默认 `http://127.0.0.1:19876/mcp/oauth/callback`（C8 L47–52）。2.4.3 的 MCP 实现不用它们：默认路径是 `/callback`，默认端口是随机。`/mcp/oauth/callback` 只出现在 CIMD 文档的「兼容旧客户端」条目里（D2 L258）。【已验证】
- 两个 core 目录（`…752g5j6…` 与 `…udgjolb…`）中 `dist/mcp/oauth.js` 的 SHA-256 相同，结论对两份都成立。【已验证】

## 2. 让 redirect URI 变成域名：SDK 的配置入口

`mcp.add` 的 `config`（remote）里的 `oauth` 字段，类型为 `OAuthConfig | false`。2.4.3 使用 **snake_case**，与 V1 文档的 camelCase 不同。

| 字段 | 类型 | 含义与作用点 | 证据 |
|---|---|---|---|
| `client_id` | `string?` | 静态（预注册）客户端。设了就不做 CIMD/DCR，日志标 `registration: "static"` | 【已验证】S1 `mcp.js` L40；C1 L236、L509–513；D2 L234、L291 |
| `client_secret` | `string?` | 有值则 `token_endpoint_auth_method = client_secret_post`，否则 `none`（公共客户端）；需配合 `client_id` 才有意义 | 【已验证】S1 L41；C1 L236、L257 |
| `scope` | `string?` | DCR 的 `clientMetadata.scope`；传给 `auth()`，优先于 `WWW-Authenticate` 里的 scope；刷新时再用 | 【已验证】C1 L258、L405、L559、L574 |
| `callback_port` | `Int`，1–65535 | 本地监听端口，优先级最高 | 【已验证】S1 L43；C1 L485 |
| `redirect_uri` | `string?` | 注册并使用的 redirect URI；同时决定本地监听的 path，端口为其显式端口（无端口则不贡献端口）；设了即禁用 CIMD | 【已验证】S1 L44；C1 L443、L478、L509、L515；D2 L295 |
| `auth_server_metadata_url` | `string?`（有 description） | AS 元数据文档 URL，用于 PRM 没写 AS 的服务；设了则跳过 PRM 发现，直接读该文档 | 【已验证】S1 L45–47；C1 L200–213 |

- 类型出处：Effect Schema `Mcp.OAuthConfig`（S1 `mcp.js` L39–49，类型 `mcp.d.ts` L25–34），`RemoteConfig.oauth: Union([OAuthConfig, false])`（S1 L54）。客户端类型 `mcp.add` 的 `config` 与之一致（CL `types.d.ts` L3636–3643、L5460–5467）。【已验证】
- 校验：`redirect_uri` 与 `auth_server_metadata_url` 只做 `URL.parse`，失败则报 `InvalidConfigError`；**没有** https/回环限制，自定义 scheme 也能通过。【已验证】C3 L31–38
- V1 命名兼容层：V1 的 `clientId / clientSecret / callbackPort / redirectUri` 迁移到 V2 的 snake_case（C7 `zxykpz91` L242–259；`r4rpex5a` L116–126）。V1 配置 schema 里的 `McpOAuthConfig` 只有 `clientId/clientSecret/scope/callbackPort/redirectUri`，没有 `auth_server_metadata_url`（C8 L39–53）。本项目走 `sdk.mcp.add`，传的是 V2 格式，用 snake_case。【已验证】
- 这几个字段都进入 MCP server 的配置指纹（连接共享与重建依据），改了 `redirect_uri` 会让该 server 被视为新配置（C6 L72–79）。【已验证】
- `oauth: {}`（本项目现状）全部取默认。`oauth: false` 则不注册 OAuth integration（C5 L374–375）。【已验证】

## 3. 设成域名后：本地回调服务与 `complete`

### 3.1 本地 127.0.0.1 监听仍会起

- `listen(...)` 无条件执行，与 `redirect_uri` 是否设置无关；`Effect.addFinalizer` 在 attempt 结束时关闭它。【已验证】C1 L479–488
- 监听只处理路径 = `redirectPath` 的请求：校验 `error`、`state`、`code`，成功后把 `{code, iss, host, response}` 放入 `Deferred`，由 `auth()` 用它换 token，并在响应里渲染成功页。`state` 不匹配会立即失败（400 + attempt 失败）。【已验证】C1 L446–477、L565–578
- 设了域名 `redirect_uri` 后，浏览器被重定向到域名，不会到达这个 127.0.0.1 监听。`redirect_uri` 若无显式端口，监听端口是随机的，白白占用到 attempt 结束。【已验证】C1 L478、L485–487（推断：浪费一个端口，无副作用）

### 3.2 code 如何回到 SDK：两条路

**路径 A（推荐，不依赖监听）：网关接住回调，调 `complete`。**

- `integration.oauth.complete({ integrationID, attemptID, code })`：对 `mode: "auto"` 且带 `submit` 的 attempt，`code` 非空即走 `submit(code)`。MCP 的 attempt 总是 `auto` + `submit`，因此 `Attempt.paste === true`。【已验证】C4 L369–371、L377、L544–545；C1 L583–589；S1 `integration.js` L69–70
- `code` 参数必须是**完整的回调 URL**（含 `?code=…&state=…`，有 `iss` 也要带），不是裸 code。`pasted2` 用 `URL.parse(text.trim())`，失败报 `Paste the full URL from the browser's address bar`。【已验证】C2 L11–14
- 校验：`params.get("state") !== state` → 报 `This URL belongs to a different sign-in`，**只拒绝这次粘贴，attempt 继续等待**；有 `error`/`error_description` → attempt 失败；无 `code` → 报错。URL 的 host 与 path 不参与校验。【已验证】C2 L13–22；P1 `effect/integration.d.ts` L47–50
- `iss` 原样传给 `auth()`：回调带 `iss` 必须等于 AS 元数据 `issuer`；缺 `iss` 而 AS 声明 `authorization_response_iss_parameter_supported: true` 则报错（RFC 9207）。所以转发时要保留全部查询参数。【已验证】M1 L344–351、L765–769
- `complete` 只是把 code 送进 `Deferred` 就返回；换 token 在后台 fiber 里做，结果要靠 `oauth.status` 轮询（`complete`/`failed`/`pending`）。【已验证】C1 L558–579（后台 fiber 等待 `code` 再换 token）；C4 L520–528（status）；C2 L8
- `state` 的获取：授权 URL（`attempt.url`）的查询参数里就带 `state`（`startAuthorization` 写入），网关可在 `authorize` 时解析并保存 `state → {userId, name, attemptID}`，回调到达时据此定位。【已验证】M1 L822、L1220；【推断】可行性，未运行
- 缺 `code` 调用 `complete`：auto 类型的 attempt 在创建时就置 `completing: true`，`complete({})` 会走到 `Effect.die("OAuth attempt already completing")`（缺陷，不是普通错误）。本项目 `AuthCodeBody.code` 是可选的，调用方需注意。【已验证】C4 L359、L534–550

**路径 B：反向代理转发到本地监听。**

- 把 `https://gw.example.com/<path>` 代理到 `127.0.0.1:<callback_port><path>`，浏览器走域名，监听仍然收到完整 query 并自行处理，无需 `complete`。要求固定 `callback_port`，路径保持一致。【推断】由 C1 L446–448、L485 推出，未运行
- 限制：`callback_port` 被占用直接失败（C1 L487 仅在 `pinned === undefined` 时回落随机端口），所以同一时刻只能有一个授权 attempt（多用户并发会冲突）。【已验证】C1 L485–487；并发冲突【推断】
- 网关本身就在进程内，用路径 A 不需要固定端口，没有并发冲突。

## 4. `mode: "auto"` 与 `"code"`

- 类型层面存在两种：`auto` 带 `callback: Effect` 与可选 `submit`；`code` 带 `callback(code)`。`Attempt.mode` 为 `Literals(["auto", "code"])`。【已验证】P1 L40–55；S1 `integration.js` L68；CL `types.d.ts` L1146–1151
- `complete` 对 `code` 型：缺 `code` 返回 `CodeRequiredError`；有 `code` 则调用 `callback(code)`。【已验证】C4 L536–551
- 2.4.3 的 core 里**没有任何** JS 代码返回 `mode: "code"`：对 `dist` 的 `mode: "code"` 搜索只命中 `types/integration.d.ts` L2264；`mode: "auto"` 出现在 MCP（C1 L583）和其他 9 个 chunk（`4g3wwmfs`、`5gdabqrb`、`6hmhvjzk`、`czbtxm8p`、`e99sv30b`、`m3q0g7kr`、`vpmbpaxe`、`vye4bwb0`、`yy3y83sg`）。其中 provider OAuth 的 redirect 也是写死的 `http://127.0.0.1|localhost:${port}/…`（`4g3wwmfs` L167、`5gdabqrb` L100、`6hmhvjzk` L99、`czbtxm8p` L69、`e99sv30b` L137）。【已验证】
- `code` 型留给第三方插件通过 `IntegrationOAuthMethodRegistration` 注册。**MCP 永远是 `auto`**；本项目前端若按 `mode === "code"` 分支，对 MCP 不会触发。【已验证】C5 L387–394；P1 L40–59（其他包如 `plugin-browser` 的 dist 未读，属【未验证】）
- `host.ts` L276–281 返回的 attempt 丢掉了 SDK 的 `paste: true`；MCP 场景下该字段恒为 true，需要「复制回调 URL 粘贴」UI 时可以直接按 `mode === "auto"` 判断，或补透传。【已验证】CL `types.d.ts` L1151

## 5. CIMD（Client ID Metadata Document）路径

- 常量：`CLIENT_METADATA_URL = "https://opencode.ai/oauth/opencode/client.json"`。【已验证】C1 L140
- 选择条件（四项同时满足）：没配 `oauth.client_id`、没配 `oauth.redirect_uri`、AS 元数据 `client_id_metadata_document_supported === true`、`token_endpoint_auth_methods_supported` 含 `"none"`。选中则把 `clientMetadataUrl` 交给 MCP client，后者直接把该 URL 当 `client_id`，不调用注册端点。【已验证】C1 L509–513、L523；M1 L740–748
- 文档里 `redirect_uris` 的声明：只列回环 `http://127.0.0.1/callback`、`http://localhost/callback`、`http://127.0.0.1/mcp/oauth/callback`（均不带端口，靠 RFC 8252 §7.3「回环可任意端口」）。【已验证】D2 L254–258；RFC 8252 §7.3。**实际文档**（`client.json`）本机访问返回 403，未读原文，【未验证】
- 因此：**设了 `oauth.redirect_uri`（域名）后一定不会选 CIMD**，走静态客户端或 DCR。官方文档也这么写：「A custom `redirect_uri` does not [work with CIMD], so OpenCode falls back to DCR」。【已验证】C1 L509；D2 L260
- 目标 MCP 的授权服务器：未授权 `POST /api/mcp` 返回 401，`WWW-Authenticate: Bearer resource_metadata=".../api/mcp/.well-known/oauth-protected-resource"`；PRM 指向 `https://app-dev.onesourceconnect.com/api/auth`；其 `/.well-known/oauth-authorization-server`（2026-11-30 取得）含 `registration_endpoint`、`token_endpoint_auth_methods_supported: ["none"]`、`grant_types_supported: ["authorization_code"]`，**没有** `client_id_metadata_document_supported`，也没有 `authorization_response_iss_parameter_supported`。所以该服务默认不会走 CIMD，只能 DCR 或静态 `client_id`，与 DCR 被 ELB 拦回环主机名的实测一致。【已验证】实时 GET（只读，未带任何凭据）
- 顺带：该 AS 的 `grant_types_supported` 只有 `authorization_code`，而 SDK 的 DCR 请求带 `grant_types: ["authorization_code","refresh_token"]`（C1 L255）；是否被拒未验证，不属于本研究范围。【未验证】
- MCP 规范：客户端 SHOULD 支持 CIMD，AS 声明 `client_id_metadata_document_supported` 时优先 CIMD，其次 DCR 作回退。【已验证】MCP 授权规范 L200–208；本地实现与该顺序一致。

## 6. 官方文档对远程/服务器部署的说明

文档源：`anomalyco/opencode` 仓库 `dev` 分支（`opencode.ai/docs/*` 本机返回 403，改读仓库内文档源，注意是 `dev` 分支而非 2.4.3 标签，以代码为准）。

- **V2 文档**（`services/site/src/docs/content/mcp-servers.mdx`）：
  - 「Browser on another machine」：OpenCode 跑在 SSH、容器或远程服务器时，浏览器登录后会得到打不开的页面，复制该页地址栏 URL 粘贴到登录提示框；示例 `http://127.0.0.1:52817/callback?code=...&state=...`。提示出现在 `/mcps`、`opencode mcp auth`、桌面/Web 登录对话框。【已验证】D2 L218–226
  - 「Client registration」：优先级 静态 `client_id` > CIMD（需 AS 支持且未设 `redirect_uri`）> DCR；DCR 会复用已注册客户端并监听其注册端口，端口被占用则重新注册。【已验证】D2 L228–236
  - 字段表：`callback_port`（默认依次为 `redirect_uri` 的端口、旧注册端口、随机端口）；`redirect_uri` 描述为「Pre-registered loopback URI whose path and port reach the local callback listener. Setting it disables CIMD」。【已验证】D2 L291–296
  - **文档没有描述域名/公网 `redirect_uri`，也没有写网关接住回调后转交的流程**；文档预期的服务器部署做法是「粘贴 URL」。把 `redirect_uri` 设成域名属于代码允许（C3 只做 `URL.parse`）但文档未涵盖的用法。【已验证】
- **V1 文档**（`services/site/src/docs/v1/content/mcp-servers.mdx`）：OAuth 选项只列 `clientId`、`clientSecret`、`scope`（L268–275），camelCase；没有回调/重定向说明。V1 配置 schema 里有 `callbackPort`、`redirectUri`（C8 L47–52）。本项目 2.4.3 用 snake_case，不要照搬 V1 文档字段名。【已验证】
- RFC 8252：§7.2 允许 `https` claimed-URI 重定向；§7.3 回环可任意端口；§8.3 不推荐 `localhost`，推荐 `127.0.0.1`；§8.4 服务器必须精确匹配已注册 redirect URI（回环除端口外）；§8.9 `state` 防 CSRF；§8.10 每个 AS 用独立 redirect URI。【已验证】RFC 8252 全文
- MCP 授权规范：所有 redirect URI **MUST** 是 `localhost` 或 HTTPS（L591）；客户端 MUST 在 AS 上注册 redirect URI，AS MUST 精确匹配（L615–617）。域名 `https` 符合规范。【已验证】
- RFC 7591：本研究未逐字读取，DCR 的 `redirect_uris` 语义依 SDK 代码（C1 L251）。【未验证】

## 7. 对本项目的含义与最小改动点（只描述，未改代码）

### 7.1 现状：`oauth` 配置如何传给 SDK

| 位置 | 现状 | 证据 |
|---|---|---|
| `McpAddBody`（`src/app.ts` L21–29） | 只有 `name`、`url`、`oauth: boolean`（默认 true）、`auth_server_metadata_url?`。zod `object` 默认丢弃未知键，请求里带 `redirect_uri` 会被静默忽略 | 【已验证】 |
| `McpAddInput` 与 `configFor`（`src/mcp.ts` L24、L27–39） | 构造 `{ type: "remote", url, oauth: metadataUrl ? { auth_server_metadata_url } : {} }`，或 `oauth: false`。从不写 `redirect_uri`/`callback_port`/`client_id` | 【已验证】 |
| 存储 | 整个 config 序列化进 SQLite `config_json`（`src/store.ts`） | 【已验证】 |
| 下发 | `ensureAdded`（`mcp.ts` L73–79）→ `host.mcp.add`（`host.ts` L220–221）→ `sdk.mcp.add({ server, location, config })`，config 原样透传；类型是 `Parameters<Sdk["mcp"]["add"]>[0]["config"]`（`host.ts` L88） | 【已验证】 |
| 授权入口 | `authorize`（`mcp.ts` L154–173）→ `oauthConnect`（`host.ts` L270–282）→ `sdk.integration.oauth.connect`；只取回 `attemptID/url/instructions/mode`，丢掉 `paste` | 【已验证】 |
| 完成入口 | `POST /mcp/:name/authorize/:attemptID/complete`（`app.ts` L166–185）→ `authorizeComplete`（`mcp.ts` L186–197）→ `sdk.integration.oauth.complete`；`code` 原样透传，类型 `z.string().optional()` | 【已验证】 |
| 部署域名 | `config.ts` L12 已有必填的 `PUBLIC_BASE_URL`，但 `src/` 里没有任何地方使用它 | 【已验证】grep |
| 已有旁路 | `scripts/register-mcp.ts` 对全局 server 接受任意 `config`（L15，仅拒绝 `client_secret`，L17–19），可直接写入含 `oauth.redirect_uri` 的 config | 【已验证】 |

### 7.2 要让部署域名生效，最小改动点（推断）

1. **把 `oauth.redirect_uri` 放进下发给 SDK 的 config。** 最小做法是在 `ensureAdded`/`configFor` 里，对 `oauth !== false` 的 server 合入 `redirect_uri: <PUBLIC_BASE_URL>/<回调路径>`，不写进 SQLite（域名变更无需迁移数据）。需要把 `PUBLIC_BASE_URL` 传入 `createMcpAccess`。全局 server 也可先用 `register-mcp.ts` 手工试，免改代码。【推断】
2. **新增一个浏览器回调路由**（例如 `GET <回调路径>`，不走 `auth` 中间件，因为这是 AS 触发的浏览器跳转，不带网关的 Bearer）：从 query 取 `state`，用 `authorize` 时保存的 `state → {userId, name, attemptID}` 找到 attempt，调用 `authorizeComplete(userId, name, attemptID, <完整回调 URL>)`，然后给浏览器一个"可关闭此页"的页面。完整 URL 可用 `PUBLIC_BASE_URL` + `ctx.url` 拼出（host 不参与校验）。`state` 从 `new URL(attempt.url).searchParams.get("state")` 取，要在 `authorize` 里记录。需考虑：state 表的过期清理、同一 state 只能用一次、页面不泄露 code。【推断】
3. 前端继续轮询 `GET /mcp/:name/authorize/:attemptID`，状态由 SDK 后台换 token 完成后变 `complete`。`mode` 仍是 `auto`，无需改。【已验证】C4 L520–528
4. 可选：`oauthConnect` 透传 `paste`，作为用户手动粘贴 URL 的兜底（域名回调失败或被代理拦截时）。【推断】

不需要改的：`McpAddBody` 暂时可以不加 `redirect_uri` 字段，因为 `redirect_uri` 属于部署属性，不应由终端用户在 `/mcp` 请求里自填（个人 MCP 入口 `POST /mcp` 允许普通用户加 server；若允许用户指定 `redirect_uri`，则他们能把回调指向任意域名，有风险）。【推断】

### 7.3 风险与注意点

- 浏览器回调的 `state` 是授权凭证配对的唯一依据（`complete` 只校验 `state`，不校验 host/path/session），回调路由里不要用别的用户身份顶替；`state` 是 32 字节随机数（C1 L444），表项过期后应拒绝。【已验证】C1 L444；C2 L13
- DCR 的 `application_type` 由 `redirect_uris` 推导：回环/自定义 scheme → `native`，其余（https 域名）→ `web`（M1 L582–596 注释）。AS 对 `web` 类型可能要求 https、不允许 `http` 域名。【已验证】注释，具体 AS 行为【未验证】
- 已有注册客户端只在其 `redirect_uris` 覆盖新 `registered` 时才复用，否则重新 DCR；从回环改为域名后，旧凭证里的客户端会被重新注册。【已验证】C1 L324、L516–517
- 配置里 `redirect_uri` 的 `pathname` 同时是本地监听路径；若走路径 B，两端路径必须一致。【已验证】C1 L443、L447–451
- 回调路由处于公网，需要防刷：只接受已登记的 `state`，其他一律 404。【推断】

## 8. 未解决/未验证

1. 【未验证】未实际向目标 AS 注册 `https://<域名>/...` 的 `redirect_uris`，ELB 是否放行、AS 是否接受 `web` 类型、授权页是否按域名跳转，均未实测。DCR 实测只来自委托方（域名主机名放行）。
2. 【未验证】`https://opencode.ai/oauth/opencode/client.json` 与 `opencode.ai/docs/*` 本机 403，CIMD 文档原文未读，只有 V2 文档对其内容的转述（D2 L254–258）。
3. 【未验证】未运行 OAuth 流程，路径 A（网关调 `complete`）与路径 B（代理转发）均为代码推断，未起服务验证。
4. 【未验证】`attemptLifetime`（attempt 过期时长）、`complete` 后 attempt 清理的具体行为未读（C4 之外的常量）。
5. 【未验证】RFC 7591 全文未逐字核对；`deriveApplicationType` 的实现只读到文档注释，未读函数体。
6. 【未验证】`@opencode/plugin-browser` 等其他包的 dist 是否产生 `mode: "code"`；本研究只搜了 `@opencode/core` 的 dist。
7. 【未验证】仓库文档与 2.4.3 标签的差异：文档读自 `dev` 分支，字段含义以本机 2.4.3 代码为准。
8. 【未验证】多用户并发授权时，DCR 是否对每个 attempt 重新注册（`memoryStore` 每次新建，只在有旧凭证时复用，C1 L289–307、L438–440、L516–517）；注册次数是否触发 AS 限流未知。

## 来源

仓库文件（相对于 `C:\Users\daneding\projects\bv-agent\`）：

| ID | 路径 | 使用的行 |
|---|---|---|
| R1 | `src/host.ts` | L88、L220–221、L270–301 |
| R2 | `src/mcp.ts` | L22–39、L73–79、L154–197 |
| R3 | `src/app.ts` | L20–29、L83–111、L146–190 |
| R4 | `src/store.ts` | L3–65（config_json 存取） |
| R5 | `src/config.ts` | L8–16（`PUBLIC_BASE_URL`） |
| R6 | `scripts/register-mcp.ts` | L5–25 |
| R7 | `patches/@opencode__core@2.4.3.patch` | 只改 `dist/chunks/space-yb20nhc3.js` |

已安装包（`node_modules/.pnpm/` 下）：

| ID | 路径 | 使用的行 |
|---|---|---|
| C1 | `@opencode+core@2.4.3_patch_hash=dmq5sy537myeyn5daupxywvnne_@ai-sdk+provider-utils@5.0.86_@ope_752g5j6wm3jyjaxgmzkt3dtyni/node_modules/@opencode/core/dist/mcp/oauth.js`（另一同 hash 目录 `…udgjolbrbjjpqrwe7heymtmxva` 内容相同） | L140、L200–213、L234–279、L324–328、L429–595（`authorize`）、L443、L444、L478–488、L509–534、L558–589 |
| C2 | 同上 `dist/chunks/space-0damzq9p.js`（`redirect.ts`：`submit2`、`pasted2`） | L8–22 |
| C3 | 同上 `dist/chunks/space-xrg4baf5.js`（`target.ts`） | L27–39 |
| C4 | 同上 `dist/chunks/space-txtq4ymc.js`（Integration 服务） | L343–380、L518–556 |
| C5 | 同上 `dist/chunks/space-8cmezc4p.js`（MCP 服务注册 integration） | L372–396、L408–415 |
| C6 | 同上 `dist/chunks/space-bbf22nng.js`（配置指纹） | L64–79 |
| C7 | 同上 `dist/chunks/space-zxykpz91.js`、`space-r4rpex5a.js`（V1→V2 迁移） | `zxykpz91` L242–259；`r4rpex5a` L116–126 |
| C8 | 同上 `dist/chunks/space-9zwexsxs.js`（V1 配置 schema `McpOAuthConfig`） | L39–53 |
| S1 | `@opencode+schema@2.4.3/node_modules/@opencode/schema/dist/mcp.js`、`mcp.d.ts`、`integration.js` | `mcp.js` L39–65；`mcp.d.ts` L25–34；`integration.js` L64–73 |
| P1 | `@opencode+plugin@2.4.3_…/node_modules/@opencode/plugin/dist/effect/integration.d.ts` | L40–64 |
| CL | `@opencode+client@2.4.3_effect@4.1.0/node_modules/@opencode/client/dist/promise/generated/types.d.ts` | L1146–1156、L3630–3643、L5334–5367、L5454–5467 |
| M1 | `@modelcontextprotocol+client@2.4.0/node_modules/@modelcontextprotocol/client/dist/public-CvV4ZHkX.mjs` | L344–351、L582–597、L740–775、L822–827、L1205–1220、L1397–1398 |

外部来源：

| ID | URL | 说明 |
|---|---|---|
| D2 | `https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/mcp-servers.mdx` | V2 MCP 文档，L218–226、L228–262、L264–296（`dev` 分支，2026-11-30 读取） |
| D1 | `https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/v1/content/mcp-servers.mdx` | V1 MCP 文档，L167–275 |
| MCP | `https://raw.githubusercontent.com/modelcontextprotocol/modelcontextprotocol/main/docs/specification/2025-11-25/basic/authorization.mdx` | 授权规范，L57–60、L200–208、L229、L238、L591、L615–617 |
| RFC8252 | `https://datatracker.ietf.org/doc/html/rfc8252` | §7.2、§7.3、§8.3、§8.4、§8.9、§8.10 |
| LIVE | `https://app-dev.onesourceconnect.com/api/mcp` 及其 PRM 与 AS 元数据 | 只读探测，2026-11-30 |

未能访问：`https://opencode.ai/docs/mcp-servers/`、`https://opencode.ai/oauth/opencode/client.json`（均 403）；`https://modelcontextprotocol.io/specification/…`（超时，改读其 GitHub 源文件）；`rfc-editor.org` 与 RFC 7591 全文（连接被重置/未读）。
