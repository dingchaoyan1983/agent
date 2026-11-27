# 网关以进程内方式运行 OpenCode SDK，不开启 HTTP 端口

网关需要 Agent 运行时，但只做内部调用。选用 `@opencode/sdk` 的进程内宿主，不拉起 `opencode serve`，因此少一个进程，也不必管理 serve 的密码。备选方案是 AI SDK 自研工具循环，保留为回退。代价：依赖 Node 24，并且会读取用户全局的 OpenCode 配置，网关必须显式控制配置。
