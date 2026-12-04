# bv-agent

bv-agent 是 standard-api 的对话式 Agent 网关。它为每个用户提供独立的 Workspace，在其中运行 Agent，并负责鉴权与 MCP Server 的 OAuth 授权。

## 术语

**Agent**：
在某个 Workspace 中，由 Session 驱动、以对话方式回应用户的助手。
_避免_：机器人、assistant

**Host**（宿主）：
在网关进程内运行 Agent 的引擎，目前是 OpenCode SDK。网关只通过 Host 的 interface 使用它。
_避免_：runtime、SDK（SDK 是 Host 的一个实现，不是概念本身）

**Workspace**：
某个用户专属的工作目录，Agent 在其中运行。保存该用户可见的 Skill 的同步结果；MCP Server 不写入 Workspace，只在每次 Run 前经“接入”注入运行时。
_避免_：location、租户、用户目录

**Session**：
一个用户与 Agent 之间的一条对话。同一 Session 同时只有一个 Run。
_避免_：chat、线程

**Run**：
一个 Session 里，由一条用户消息或一次后台 Subagent 完成触发、到终止事件为止的整个过程。
_避免_：turn、execution

**消息**：
Session 内的一条记录，包括用户消息、Agent 回复、Run 结束标记以及工具调用等。用户看到的历史即某 Session 的消息列表。
_避免_：event、log

**附件**：
随某条用户消息一起提交的内容（图片或文本类文件），只属于该消息，不写入 Workspace。与 Workspace 中 Agent 可读写的文件不同。
_避免_：文件、上传文件、file

**Form**：
Agent 在 Run 中向用户发起、需要用户回答才能继续的一组问题。
_避免_：question（那是创建 Form 的工具名）、popup

**待答 Form**：
已创建、尚未被回答或取消的 Form。只在所属 Run 存续期间有效。

**Skill**：
Agent 可按需加载的一组指令包，由 `SKILL.md` 描述。分**全局 Skill**（所有用户可见，随网关部署）与**个人 Skill**（用户自己添加，仅其 Workspace 可见）；同名时个人优先。
_避免_：插件、prompt 模板

**MCP Server**：
Agent 可使用其工具的外部服务。分**全局 MCP Server**（管理员登记，所有用户可见）与**个人 MCP Server**（用户自己添加，仅其 Workspace 可见）；同名时个人优先。个人 MCP Server 只能是远程服务。
_避免_：连接器、插件

**管理员**：
有权登记或移除全局 MCP Server 的人。网关本身不核验这一身份，由调用登记接口的一方负责授权。
_避免_：超级用户、运维

**同步**：
把某用户可见的 Skill（全局叠加个人）按库中记录生成到其 Workspace，使其对该用户的下一次 Run 生效。
_避免_：刷新、热更新、provision（那是首次创建 Workspace）

**Credential**：
用户完成某个 MCP Server 的 OAuth 后获得的授权结果，仅归该用户使用；全局 MCP Server 的 Credential 同样各自归属。
_避免_：token、secret

**授权**：
用户在浏览器中同意一次 MCP Server 的 OAuth 请求。每次授权只影响该用户对该 MCP Server 的授权状态。
_避免_：登录

**授权结果页**：
用户在浏览器里完成（或拒绝）一次授权后看到的页面，告知成功或失败。页面里的品牌名可由部署方替换，不配置时保持 SDK 的默认样子。
_避免_：回调页、callback 页面

**停用**：
某个用户把某个 MCP Server 标记为不参与自己的 Run，Agent 看不到它的工具；只影响该用户，可随时启用。
_避免_：关闭、删除

**接入**：
用某用户的 Credential 把一个 MCP Server 连到其 Workspace，使 Agent 能用它的工具。每次 Run 开始前进行一次；同时断开该用户已不可见的 MCP Server（例如被管理员移除的全局 MCP Server）。
_避免_：连接、注册

**Chat Client**：
Playground 中持有 Session、消息、Run 与 Form 状态的框架无关状态机，只通过 Platform 使用浏览器专属能力（事件流与持久存储）。
_避免_：store、hooks、view model

**Platform**：
Chat Client 依赖的宿主能力，目前是事件流与键值存储。
_避免_：环境、adapter（adapter 指 UI 框架的绑定层）
