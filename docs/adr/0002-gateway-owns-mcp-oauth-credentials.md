# MCP 的 OAuth 凭据由网关自己持有

OpenCode 的 integration / credential 接口可以保存 OAuth 凭据，但凭据是否按 Workspace 隔离尚未验证。为了让多用户场景的隔离边界由网关控制，网关自己完成授权码 + PKCE 流程，把加密后的 token 存入自己的数据库，并在启动会话时通过 `mcp.add` 的 headers 注入。代价：需要自己实现回调与 token 刷新。
