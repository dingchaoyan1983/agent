# MCP Server 每次 Run 前用 mcp.add 注入，不写入 opencode.jsonc

个人 MCP Server 的请求头含用户密钥。写入 `opencode.jsonc` 会让密钥落盘，且依赖文件监听器（约 100ms 防抖）生效，存在竞态；`mcp.remove` 还会连带隐藏配置文件里的同名项。因此全局与个人 MCP Server 统一在每次 Run 前从库字段生成 config，经 `mcp.add` + `connect` 注入内存，Workspace 不再生成 `opencode.jsonc`（工具禁用列表在全局配置里）。Skill 无密钥，仍写入 Workspace 的 `.agents/skills/`，由 Host 的监听器重扫。

代价：`sdk.mcp.*` 写方法在 2.4.1 已标 deprecated，升级 SDK 时需迁到 `sdk.experimental.mcp.*`；`mcp.add` 仅存于内存，进程重启后靠下一次 Run 全量重新注入。
