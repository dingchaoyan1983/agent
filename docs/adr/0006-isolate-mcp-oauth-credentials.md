# 用 SDK 注册名隔离 MCP OAuth 授权

SDK 用 MCP 注册名和 URL 生成 Integration ID，Credential 按该 ID 保存。使用同一个公开名称和 URL 注册时，Workspace 目录不参与 Credential 的归属。

网关保留 MCP 的公开名称，从用户 ID、条目来源（个人或全局）、名称和 URL 派生 OAuth MCP 的 SDK 注册名。接入使用注册名；授权和状态使用 `mcp.list` 返回的 Integration ID。不需要 SDK 补丁或网关侧映射表。同一用户移除个人覆盖后，再次接入时使用原来的全局注册名。

代价：OAuth MCP 的 Agent 工具标识随注册名变化；SDK 的授权说明也可能包含注册名。旧 Credential 无法可靠归属，升级后要求重新授权，网关不按旧 ID 查询、不复用或删除旧 Credential。注册名是持久授权身份，修改派生规则会使已有授权失联。
