# MCP OAuth 交给 SDK Integration

`mcp.add` 一个 remote 时，SDK 会自动为它注册一个 Integration（`integrationID = mcp_<hash(name,url)>`，method 类型 `oauth`）。授权由 `sdk.integration.oauth.connect/status/complete/cancel` 完成，credential 由 SDK 保存，`mcp.connect` 通过 `selectCredential` / `connectProvider` 自动使用。

因此 bv-agent 不再维护自己的 OAuth client：`src/oauth.ts`、`credentials`/`oauth_states` 表、`/oauth/*` 路由、`TOKEN_KEY` 与 `crypto.ts` 全部删除。MCP 配置直接使用 SDK 的 `RemoteConfig`，只拒绝 `client_secret`（密钥不落盘）。

代价：

- 授权行为依赖 SDK 的 Integration 实现，升级 SDK 时要复核 `integration.oauth.*`。
- credential 存在 SDK 自己的存储里，网关无法直接读取或迁移。
- Figma 这类拒绝 DCR 的提供方仍然要求预注册 `client_id`（可以写进 `config.oauth`），SDK 不会绕过这个限制。
- 元数据发现不规范的提供方（例如在 RFC 8414 路径返回 HTML 而不是 404 或 JSON）会让 SDK 的发现中断，可在 `config.oauth.auth_server_metadata_url` 直接指定授权服务器元数据地址，SDK 会跳过发现。

本 ADR 取代 `docs/adr/0002-gateway-owns-mcp-oauth-credentials.md` 中「网关持有 credential」的部分。

SDK 仍按 `name` 和 `url` 生成 Integration ID；网关改为传入按用户和条目派生的 SDK 注册名，见 [ADR 0006](0006-isolate-mcp-oauth-credentials.md)。
