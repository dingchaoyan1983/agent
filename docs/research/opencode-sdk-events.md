# OpenCode SDK 2.4.3 `sdk.events.subscribe` 事件清单

- 研究对象：`@opencode/sdk@2.4.3`（本项目固定版本，经 `src/host.ts` L162 `sdk.events.subscribe({ signal })` 使用）对外发出的全部事件，以及订阅语义、session id 字段位置、Subagent 的事件表示。
- 来源：以 `node_modules/.pnpm` 下 2.4.3 发布包（schema / client / protocol / server / core / sdk 的 `dist`）为主；官方文档与 GitHub 仓库只用于核对版本差异。2.4.3 与 dev 分支、v1 的差异单独标注。
- 标记：【已验证】= 读过 2.4.3 的源码/类型，或在本机用探针跑出过；【推断】= 由代码推出，未运行验证；【未验证】= 没找到一手来源。
- 本研究没有改动项目代码、配置和 `data\`。探针（下称 PROBE）用临时目录里的脚本，经 `src/host.ts` 的 `createHost` 起一个进程内 SDK，模型端是本机起的 OpenAI 兼容假服务（不需要 API key），数据库与 `HOME` 都在临时目录；脚本和输出用完已删除，样例以文中摘录为准。

## 摘要

1. 公开事件流共 **104 个具名事件 + 开放的 `rpc.*`**：业务事件 100 个（47 个 durable、53 个 ephemeral）+ `server.connected` + 3 个 `experimental.space.*`。schema 里另有若干内部事件、v1 遗留事件不会出现在流里。
2. `sdk.events.subscribe` 是进程内 SSE：**全局**（所有 location、所有 Session 混在一起），只有 `types` 过滤，**无重放、无游标、无自动重连**，断开期间的事件丢失；durable 事件带 `durable.seq`（按 Session 单调递增），可用来去重和排序。
3. **sessionID 位置不统一**：多数事件在 `data.sessionID`；`form.created` 在 `data.form.sessionID`；`experimental.job.updated` 在 `data.info.sessionID`（并带 `info.childSessionID`）；不少事件没有 `location`，不能用 `location` 归属。
4. **Subagent = 子 Session（`parentID`）+ `subagent` 工具**（2.4.3 里没有 `task` 工具），一律后台运行。子 Session 发出完整的独立事件流；父 Session 通过 `session.tool.progress` / `session.created.parentID` / `experimental.job.updated` 得知子 id，子结束后父收到 `session.inbox.enqueued`（synthetic 报告）并被唤醒，开始新的一轮 Run。
5. 网关当前的缺口：`/sessions/events` 的 `STREAMED` 集合不含 `form.*`；没处理 `permission.asked`、`experimental.job.updated`、`session.step.failed`、`session.retry.scheduled`、`mcp.status.changed` 等；`session.status`、`session.idle`、`session.tool.input.delta` 虽在清单里，2.4.3 实际不会发出。

## 0. 来源路径简写

下表中的路径都在项目根 `C:\Users\daneding\projects\agent` 下，行号为文件内 1 起的行号。

| 简写 | 路径 |
|---|---|
| `S` | `node_modules/.pnpm/@opencode+schema@2.4.3/node_modules/@opencode/schema/dist/` |
| `P` | `node_modules/.pnpm/@opencode+protocol@2.4.3/node_modules/@opencode/protocol/dist/` |
| `CL` | `node_modules/.pnpm/@opencode+client@2.4.3_effect@4.1.0/node_modules/@opencode/client/dist/`（`chunks/service-probe-*.js` 为打包产物） |
| `SV` | `node_modules/.pnpm/@opencode+server@2.4.3_@ai-sdk+provider-utils@5.0.86_@opentelemetry+api@1.9.0_@opentelemetry+_ag7jp3d536cst2sodginlkt2cm/node_modules/@opencode/server/dist/`（`chunks/options-*.js`） |
| `C` | `node_modules/.pnpm/@opencode+core@2.4.3_patch_hash=dmq5sy537myeyn5daupxywvnne_@ai-sdk+provider-utils@5.0.86_@ope_udgjolbrbjjpqrwe7heymtmxva/node_modules/@opencode/core/dist/chunks/`（`space-*.js`；`@opencode/sdk` 链接到的就是这一份） |
| `SDK` | `node_modules/@opencode/sdk/dist/`（符号链接到 `.pnpm/@opencode+sdk@2.4.3_…`） |
| `G` | 网关源码 `src/…` |
| `SCR` | `.scratch/tool-events.jsonl`（仓库里已有的真实事件样例，由 `.scratch/tool-event-probe.ts` 用假模型生成） |

`patches\@opencode__core@2.4.3.patch` 只改了 `dist/chunks/space-yb20nhc3.js`（OAuth 授权结果页的品牌名），**没有改动任何事件**【已验证】（patch L1-L53）。

## 1. 事件清单

### 1.1 总览与信封

- 公开流的类型集合：`EventManifest.ServerDefinitions` 100 个（S event-manifest.js:L41-L47），加上 `server.connected`、`Space.Event.Definitions` 的 3 个、`rpc.*`（P groups/event.js:L20-L39）。服务端只发布 `isOpenCodeEvent` 为真的事件（P groups/event.js:L68，SV chunks/options-p1jjgjy0.js:L56-L58）。【已验证】
- SDK 类型里的联合与此一致：104 个字面量 + `` `rpc.${string}` ``（CL promise/client.d.ts:L406；`types` 入参见 CL promise/generated/types.d.ts:L5744-L5746）。【已验证】
- 事件信封（JSON，经 `JSON.stringify` 直接成帧：SV chunks/options-p1jjgjy0.js:L35-L38）：

  ```text
  { id: "evt_…", created: <ms>, type, metadata?: {…}, location?: {directory, workspaceID?}, durable?: {aggregateID, seq, version}, data: {…} }
  ```

  - `durable` 只在 durable 事件上有；`aggregateID` 对 Session 事件就是 sessionID，`seq` 是该 Session 内单调递增的整数，从 `session.created` 的 0 开始（S event.js:L16-L43；C space-6cz82thb.js:L219-L222）。ephemeral 事件没有 `durable`，也没有 `seq`。【已验证】
  - `location` 可选：由发布时的 `Location.Service` 或显式参数决定，`{global:true}` 的事件没有（C space-6cz82thb.js:L293-L304）。实测 `session.execution.*`、`session.usage.updated`、`experimental.job.updated`、`session.inbox.enqueued`（synthetic）都没有 `location`（SCR L2、L16；PROBE）。【已验证】
  - `server.connected` 是特例：`{id, type, data:{stream}}`，没有 `created`（SV chunks/options-yxaa9z2p.js:L17-L21；PROBE 第 1 条）。
  - 无 payload 的事件，`data` 是空对象 `{}`（CL promise/generated/types.d.ts:L2494-L2503；PROBE）。
- 类型简写：`Session.ID` = `ses_…`，`Session.Message.ID` = `msg_…`，`Form.ID` = `frm_…`，`Permission.ID` = `per_…`，`Event.ID` = `evt_…`；`Session.StructuredError = {type, message, status?, response?:{body}, retryAfterMs?}`；`Tool.Content = {type:"text",text} | {type:"file",uri,mime,name?}`；`Location.Ref = {directory, workspaceID?}`（S session-error.js:L4-L11、tool.js:L25-L37、form.js:L102-L128）。`?` 表示可选字段。

下面各表的字段列由 `EventManifest.ServerDefinitions` 的 schema 直接导出（`Schema.toJsonSchemaDocument`），不是手抄；`来源` 列里 `S` 是事件定义处，`C`/`SV` 是发布点（找不到发布点的写“发布点未定位”）。

### 1.2 公开流里的事件（100 个）

#### A. Run 生命周期（session.execution.* / step.* / retry）

每个 Session（含子 Session）各自发出一套；这是网关判定 Run 起止的依据。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.execution.started` | durable v1 | `{sessionID: Session.ID}` | Session 的 Run 开始（用户 prompt 入队后、或后台 Subagent 完成唤醒父 Session 时）。 | S session-event.js:L204; C space-bmaej5ke.js:L116-L118 |
| `session.execution.succeeded` | durable v1 | `{sessionID: Session.ID}` | Run 正常结束（Session 回到 idle）。一次 Run 可能处理多条 prompt，仍只发一次。 | S session-event.js:L205; C space-bmaej5ke.js:L159-L161 |
| `session.execution.failed` | durable v1 | `{sessionID: Session.ID, error: Session.StructuredError}` | Run 以未处理错误结束。 | S session-event.js:L206; C space-bmaej5ke.js:L165 |
| `session.execution.interrupted` | durable v1 | `{sessionID: Session.ID, reason: "user"\|"shutdown"\|"superseded"\|"inactivity"}` | Run 被中断。`reason`：`user`（调用 interrupt，实测）、`shutdown`、`superseded`、`inactivity`。`superseded`、`inactivity` 的触发条件未追踪。`shutdown`（宿主关闭）时不发 succeeded/failed；重启后是否续跑依据项目笔记 opencode-question-tool.md，未在 2.4.3 复验。 | S session-event.js:L211; C space-bmaej5ke.js:L126-L131, L162-L164 |
| `session.step.started` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, agent: Agent.ID, model: Model.Ref, snapshot?: Snapshot.ID, started: integer}` | 一次模型请求（step）开始；一个 Run 含若干 step（工具调用后会续一个新 step）。 | S session-event.js:L278; C space-es1jgvgv.js:L64 |
| `session.step.first-token` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID}` | provider 流出第一个输出 token（可能先于 reasoning/text/tool 的 started）。 | S session-event.js:L292; C space-es1jgvgv.js:L86 |
| `session.step.streamed` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID}` | provider 响应体读完（独立于工具是否完成，先于 tool.success）。 | S session-event.js:L301; C space-es1jgvgv.js:L76 |
| `session.step.ended` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, finish: "stop"\|"length"\|"tool-calls"\|"content-filter"\|"error"\|"unknown", rawFinish?: string, native?: Session.Message.Native, cost: Money.USD, tokens: TokenUsage.Info, snapshot?: Snapshot.ID, files?: RelativePath[]}` | step 正常结束。`finish`：`stop`/`length`/`tool-calls`/`content-filter`/`error`/`unknown`。 | S session-event.js:L309; C space-gj0vsajb.js:L206 |
| `session.step.failed` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, error: Session.StructuredError, finish?: "content-filter", rawFinish?: string, native?: Session.Message.Native, cost?: Money.USD, tokens?: TokenUsage.Info, snapshot?: Snapshot.ID, files?: RelativePath[]}` | step 失败（如 provider 报错、content-filter、被中断）。中断样例：`error={type:"aborted",message:"Step interrupted"}`。 | S session-event.js:L324; C space-es1jgvgv.js:L296; 样例见 §5 |
| `session.retry.scheduled` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, attempt: integer, at: integer, error: Session.StructuredError}` | provider 请求失败后计划重试；`at` 为重试时间戳，`attempt` 从 1 起。 | S session-event.js:L496; C space-86y4sekh.js:L46 |
| `session.usage.updated` | ephemeral | `{sessionID: Session.ID, cost: Money.USD, tokens: TokenUsage.Info}` | 每个 step 结束后推送当前 Session 的累计 cost/tokens（ephemeral，无 seq）。 | S session-event.js:L145; C space-3xx1f541.js:L136-L147（projector 在累计用量变化后发布）; 样例 SCR L16、L28、L36 |

#### B. 消息内容（user inbox / assistant 文本与推理 / synthetic / shell）

用户消息不是单独的 `session.user.*` 事件，而是 inbox 项：`enqueued` → `delivered`。assistant 的文本/推理按 `ordinal` 分片，deltas 是 ephemeral，`ended` 带完整文本。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.inbox.enqueued` | durable v1 | `{sessionID: Session.ID, inboxID: Session.Message.ID, item: Session.Inbox.Item}` | 有输入进入 Session 收件箱：用户 prompt（`item.type:"user"`）、synthetic（如 Subagent 报告）、compaction、move。 | S session-event.js:L184; C space-d3aw99sr.js:L206 |
| `session.inbox.delivered` | durable v1 | `{sessionID: Session.ID, inboxID: Session.Message.ID}` | 收件箱项被 Run 取走，进入上下文。该事件之后的输出才属于这条消息的回复。 | S session-event.js:L179; C space-d3aw99sr.js:L364 |
| `session.inbox.cancelled` | durable v1 | `{sessionID: Session.ID, inboxID: Session.Message.ID}` | 收件箱项在取走前被取消。 | S session-event.js:L192; C space-d3aw99sr.js:L240 |
| `session.inbox.delivery.changed` | durable v1 | `{sessionID: Session.ID, inboxID: Session.Message.ID, delivery: Session.Inbox.Delivery}` | 收件箱项的投递方式在 `steer`/`queue` 间切换。 | S session-event.js:L197; C space-d3aw99sr.js:L244, L249 |
| `session.text.started` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer}` | assistant 一段文本开始。 | S session-event.js:L343; C space-es1jgvgv.js:L318 |
| `session.text.delta` | ephemeral | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer, delta: string}` | assistant 文本增量（ephemeral）。runner 以 100 ms 批量合并后发出。 | S session-event.js:L353; C space-es1jgvgv.js:L42, L126-L135, L171 |
| `session.text.ended` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer, text: string, native?: Session.Message.Native}` | 一段文本结束，`text` 为完整值（durable；重放条件见 §2.3）。 | S session-event.js:L362; C space-es1jgvgv.js:L163 |
| `session.reasoning.started` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer, native?: Session.Message.Native}` | 推理段开始。 | S session-event.js:L376; C space-es1jgvgv.js:L334 |
| `session.reasoning.delta` | ephemeral | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer, delta: string}` | 推理增量（ephemeral，同样 100 ms 批量）。 | S session-event.js:L387; C space-es1jgvgv.js:L171 |
| `session.reasoning.ended` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, ordinal: integer, text: string, native?: Session.Message.Native}` | 推理段结束，`text` 为完整推理。 | S session-event.js:L396; C space-es1jgvgv.js:L163 |
| `session.synthetic` | durable v1 | `{sessionID: Session.ID, text: string, description?: string, metadata?: object}` | 系统往 Session 追加一条合成消息（如输出超长后的“继续”提示）。注意：Subagent 完成报告走的是 `inbox.enqueued`（`item.type:"synthetic"`），实测不带 `session.synthetic`。 | S session-event.js:L233; C space-xhsak3b4.js:L395, space-1zsf8j7m.js:L68 |
| `session.instructions.updated` | durable v2 | `{sessionID: Session.ID, delta: Record<string,Instruction.Hash \| "removed">, text?: string}` | 指令集（环境、日期、AGENTS.md 等）的 delta；Run 开始时发一次初始基线（`metadata.instructions.initial=true`）。 | S session-event.js:L217; C space-z9fxr5rg.js:L54; 样例 SCR L3 |
| `session.skill.activated` | durable v1 | `{sessionID: Session.ID, id: Skill.ID, name: Skill.Name, text: string}` | Session 内激活了某个 Skill。 | S session-event.js:L245; C space-7d6mf2x1.js:L206 |
| `session.shell.started` | durable v1 | `{sessionID: Session.ID, shell: Shell.Info}` | 用户经 session shell 接口执行命令（非模型工具）开始。 | S session-event.js:L258; C space-7d6mf2x1.js:L185 |
| `session.shell.ended` | durable v1 | `{sessionID: Session.ID, shell: Shell.Info, output: {output: string, cursor: integer, size: integer, truncated: boolean}}` | 同上，结束并带合并输出。 | S session-event.js:L266; C space-7d6mf2x1.js:L191 |

#### C. 工具（session.tool.*）

同一次工具调用以 `data.id`（provider 的 call id）串联；`assistantMessageID` 指向所属 assistant 消息。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.tool.input.started` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, name: string}` | 模型开始生成某工具的入参（带工具名 `name`）。 | S session-event.js:L417; C space-es1jgvgv.js:L214 |
| `session.tool.input.delta` | ephemeral | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, delta: string}` | 入参增量。**2.4.3 的 runner 没有发布点**（`fragments("tool input", ...)` 未传 delta 回调），实测从未出现。 | S session-event.js:L426; C space-es1jgvgv.js:L92-L104, L180（推断，未见发布点）; §5.1 样例中未出现 |
| `session.tool.input.ended` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, text: string}` | 入参生成完毕，`text` 为原始 JSON 字符串。 | S session-event.js:L433; C space-es1jgvgv.js:L185 |
| `session.tool.called` | durable v1 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, input: object, executed: boolean, native?: Session.Message.Native}` | 工具调用已确定（入参已解析成对象 `input`）；`executed=true` 表示 provider 侧执行的托管工具。 | S session-event.js:L442; C space-es1jgvgv.js:L380 |
| `session.tool.progress` | ephemeral | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, metadata: object}` | 运行中工具的实时元数据（ephemeral，整体替换式）。`subagent` 工具用它在启动时回报 `{sessionID: <子 Session>, status:"running"}`；`question` 等普通工具实测未发。 | S session-event.js:L453; C space-es1jgvgv.js:L446-L457, space-mefc8v2f.js:L143 |
| `session.tool.success` | durable v2 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, content: Tool.Content[], metadata?: object, executed: boolean, native?: Session.Message.Native}` | 工具成功。`content` 非空（`text`/`file`），`metadata` 为 UI 元数据。durable v2。 | S session-event.js:L461; C space-es1jgvgv.js:L416, L472 |
| `session.tool.failed` | durable v2 | `{sessionID: Session.ID, assistantMessageID: Session.Message.ID, id: string, error: Session.StructuredError, content?: Tool.Content[], metadata?: object, executed: boolean, native?: Session.Message.Native}` | 工具失败。`error:{type,message,...}`。durable v2。`subagent` 工具被中断时 message 会追加 `(sessionID: <子>)`。 | S session-event.js:L480; C space-es1jgvgv.js:L258-L262, L405 |

#### D. Session 管理与子 Session 关系

`session.created` 带 `parentID` 即是子 Session（见 §3、§4）。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.created` | durable v1 | `{sessionID: Session.ID, projectID: Project.ID, location: Location.Ref, subpath?: RelativePath, parentID?: Session.ID, slug: string, title?: string, agent?: Agent.ID, model?: Model.Ref, metadata?: Session.Metadata, permissions?: Permission.Ruleset, version: string}` | Session 创建（含 Subagent 的子 Session；`parentID` 只在子 Session 上有值）。seq 总为 0。 | S session-event.js:L36; C space-7xry6zp6.js:L207, L212 |
| `session.forked` | durable v2 | `{sessionID: Session.ID, parentID: Session.ID, boundary: Session.ForkBoundary, instructions?: object, instructionEntries?: InstructionEntry.Snapshot}` | 从父 Session fork 出新 Session；`sessionID` 是新 Session，`parentID` 是来源。 | S session-event.js:L161; C space-7xry6zp6.js:L250 |
| `session.deleted` | durable v2 | `{sessionID: Session.ID}` | Session 被删除：先 interrupt 并取消其 Job，再发本事件，之后递归删除子 Session（各自再发一次）。durable v2。 | S session-event.js:L153; C space-7xry6zp6.js:L272-L282 |
| `session.agent.selected` | durable v1 | `{sessionID: Session.ID, agent: Agent.ID, previous?: Agent.ID}` | Session 切换 agent。 | S session-event.js:L55; C space-7d6mf2x1.js:L122 |
| `session.model.selected` | durable v1 | `{sessionID: Session.ID, model: Model.Ref, previous?: Model.Ref}` | Session 切换模型。 | S session-event.js:L64; C space-7d6mf2x1.js:L128 |
| `session.moved` | durable v1 | `{sessionID: Session.ID, location: Location.Ref, projectID: Project.ID, subpath?: RelativePath}` | Session 被移到另一个 location/目录。 | S session-event.js:L73; 发布点未定位（推断：session.move 接口） |
| `session.renamed` | durable v1 | `{sessionID: Session.ID, title: string}` | 标题变更（手动或自动生成标题）。 | S session-event.js:L81; C space-7d6mf2x1.js:L93, space-q9zkpms7.js:L171 |
| `session.metadata.updated` | durable v1 | `{sessionID: Session.ID, metadata: Session.Metadata}` | 宿主附加的 Session metadata 变更。 | S session-event.js:L89; C space-7d6mf2x1.js:L109 |
| `session.permissions` | durable v1 | `{sessionID: Session.ID, permissions: Permission.Ruleset}` | Session 级权限规则集变更。 | S session-event.js:L97; C space-7d6mf2x1.js:L113 |
| `session.viewed` | durable v1 | `{sessionID: Session.ID, idle: number}` | 客户端标记已查看（带 idle 水位）。 | S session-event.js:L105; C space-7d6mf2x1.js:L89 |
| `session.archived` | durable v1 | `{sessionID: Session.ID}` | Session 归档。 | S session-event.js:L114; C space-7d6mf2x1.js:L99 |
| `session.unarchived` | durable v1 | `{sessionID: Session.ID}` | Session 取消归档。 | S session-event.js:L119; C space-7d6mf2x1.js:L105 |

#### E. 压缩与回滚

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.compaction.started` | durable v1 | `{sessionID: Session.ID, reason: "auto"\|"manual", inputID?: Session.Message.ID}` | 上下文压缩开始（`auto` 或 `manual`）。 | S session-event.js:L509; C space-qvnh6wya.js:L252 |
| `session.compaction.delta` | ephemeral | `{sessionID: Session.ID, text: string}` | 压缩摘要增量（ephemeral）。 | S session-event.js:L518; C space-qvnh6wya.js:L535 |
| `session.compaction.ended` | durable v1 | `{sessionID: Session.ID, reason: "auto"\|"manual", model?: Model.Ref, native?: Session.Message.Native, text: string, cost?: Money.USD, tokens?: TokenUsage.Info}` | 压缩完成，`text` 为摘要。 | S session-event.js:L525; C space-qvnh6wya.js:L620 |
| `session.compaction.failed` | durable v1 | `{sessionID: Session.ID, reason: "auto"\|"manual", error: Session.StructuredError, inputID?: Session.Message.ID, cost?: Money.USD, tokens?: TokenUsage.Info}` | 压缩失败。 | S session-event.js:L540; C space-qvnh6wya.js:L605, space-xhsak3b4.js:L232, L239, L416 |
| `session.revert.staged` | durable v1 | `{sessionID: Session.ID, revert: Session.Revert}` | 暂存一个回滚边界。 | S session-event.js:L555; C space-nxkkd7bv.js:L67 |
| `session.revert.cleared` | durable v1 | `{sessionID: Session.ID}` | 清除暂存回滚。 | S session-event.js:L560; C space-nxkkd7bv.js:L86 |
| `session.revert.committed` | durable v1 | `{sessionID: Session.ID, to: Session.Message.ID}` | 提交回滚，`to` 是回滚到的消息 id（语义细节未追踪）。 | S session-event.js:L561; C space-nxkkd7bv.js:L94 |

#### F. Form（question 工具形成的待答表单）

三个事件都是 ephemeral。**sessionID 位置不一致**：created 在 `data.form.sessionID`，replied/cancelled 在 `data.sessionID`（类型是普通 string，不是 SessionID 品牌类型）。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `form.created` | ephemeral | `{form: Form.Info}` | 表单创建并挂起（`question` 工具或宿主自建）。`form.metadata.kind:"question"`，`form.metadata.tool={messageID,id}`，字段 key 为 `q0..qN`。 | S form.js:L125; C space-947n22cf.js:L113; 样例见 §5 |
| `form.replied` | ephemeral | `{id: Form.ID, sessionID: string, answer: Form.Answer}` | 表单被回复。 | S form.js:L126; C space-947n22cf.js:L141 |
| `form.cancelled` | ephemeral | `{id: Form.ID, sessionID: string}` | 表单被取消（带/不带 message 的后果见项目笔记 opencode-question-tool.md）。 | S form.js:L127; C space-947n22cf.js:L157 |

#### G. 权限

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `permission.asked` | ephemeral | `{id: Permission.ID, sessionID: Session.ID, action: string, resources: string[], save?: string[], metadata?: object, source?: Permission.Source, message?: string}` | 工具权限为 `ask` 时创建待批请求，Run 会挂起直到回复（挂起行为见项目笔记 opencode-question-tool.md 步骤 3，未在 2.4.3 复验）。载荷 = `Permission.Request`。 | S permission.js:L30; C space-bq693g7f.js:L227 |
| `permission.replied` | ephemeral | `{sessionID: Session.ID, requestID: Permission.ID, reply: Permission.Reply}` | 权限请求被回复（`reply`：`once`/`always`/`reject`）。注意 id 字段叫 `requestID`，不叫 `id`。 | S permission.js:L31-L38; C space-bq693g7f.js:L151, L280, L293, L318 |

#### H. MCP

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `mcp.status.changed` | ephemeral | `{server: string}` | 某 MCP server 的连接状态落定（connected/failed/needs_auth/closed）；载荷只有 `server`，状态需另调 `mcp.list`。 | S mcp-event.js:L16-L23; C space-8cmezc4p.js:L481, L488, L493, L502, L592, L604, L678, L768 |
| `mcp.resources.changed` | ephemeral | `{server: string}` | 某 MCP server 的资源列表变化。 | S mcp-event.js:L10-L15; 发布点未定位 |
| `experimental.mcp.event` | ephemeral | `{id: string, server: string, name: string, eventId: string, timestamp: string, data: {}, cursor: string \| null, truncated?: boolean \| null}` | MCP Events（草案扩展）订阅收到的事件；至少一次投递，需按 `id`+`eventId` 去重。 | S mcp-event.js:L25-L41; C space-8cmezc4p.js:L354 |

#### I. 集成 / Provider / 配置类（载荷基本为 `{}`，仅作“刷新”信号）

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `credential.updated` | ephemeral | `{integrationID: Integration.ID, credentialID: Credential.ID}` | 某集成的登录被新增/改名/删除。 | S credential.js:L9-L13; 发布点未定位 |
| `credential.switched` | ephemeral | `{integrationID: Integration.ID, credentialID: Credential.ID \| null}` | 某集成的激活登录被切换。 | S credential.js:L14-L17; 发布点未定位 |
| `integration.updated` | ephemeral | `{}` | 集成列表变化。 | S integration.js:L43; C space-txtq4ymc.js:L515 |
| `provider.updated` | ephemeral | `{}` | Provider 列表变化。 | S provider.js:L21; C space-12n3gp72.js:L449 |
| `model.updated` | ephemeral | `{}` | 模型列表变化。 | S model.js:L10; C space-masrkbzw.js:L236 |
| `agent.updated` | ephemeral | `{}` | Agent 列表变化。 | S agent.js:L9; C space-ba1pfbfw.js:L81 |
| `command.updated` | ephemeral | `{}` | Command 列表变化。 | S command.js:L5; C space-a9kch81b.js:L57 |
| `skill.updated` | ephemeral | `{}` | Skill 列表变化。 | S skill.js:L26; C space-7377ga04.js:L201 |
| `plugin.updated` | ephemeral | `{}` | Plugin 列表/GUI revision 变化。 | S plugin.js:L44; C space-qv38gjap.js:L67 |
| `config.updated` | ephemeral | `{}` | 配置变化。 | S config.js:L138; C space-1d7c30pt.js:L344 |
| `reference.updated` | ephemeral | `{}` | Reference 变化。 | S reference.js:L6; C space-0ek2ddwz.js:L110 |
| `websearch.updated` | ephemeral | `{}` | Web search provider 变化。 | S websearch.js:L30; C space-0stb66kv.js:L97 |
| `artifact.updated` | ephemeral | `{}` | Artifact 变化。 | S artifact.js:L51; 发布点未定位 |
| `models-dev.refreshed` | ephemeral | `{}` | models.dev 目录刷新完成（全局事件，无 location）。 | S models-dev.js:L4; C space-a6vkb4b2.js:L667 |
| `experimental.push.updated` | ephemeral | `{}` | 推送设备/设置变化（全局事件）。 | S push.js:L55; C space-xgzjz5v5.js:L112 |

#### J. 后台 Job / Subagent

Subagent 是 `experimental.job.updated` 里 `kind:"subagent"` 的一种 Job；子 Session 自身事件见 §4。

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `experimental.job.updated` | ephemeral | `{info: Job.Info}` | 后台 Job 启动、转入后台或结束（`status`：`running`/`completed`/`error`/`cancelled`）。`info` 是 `kind` 区分的联合：`shell`/`subagent`/`image`/`video`/`codemode`。`info.sessionID` = 发起者（父）Session；subagent 另带 `childSessionID`、`agent`、`description`。 | S job.js:L18-L54; C space-rs0my5hv.js:L137; 样例见 §5 |

#### K. 终端 / 文件 / 项目 / VCS / 安装 / location

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `pty.created` | ephemeral | `{info: Pty}` | PTY 创建。 | S pty.js:L25; C space-fr0hpm76.js:L203 |
| `pty.updated` | ephemeral | `{info: Pty}` | PTY 信息变化。 | S pty.js:L26; C space-fr0hpm76.js:L212 |
| `pty.exited` | ephemeral | `{id: Pty.ID, exitCode: integer}` | PTY 进程退出。 | S pty.js:L27; C space-fr0hpm76.js:L194 |
| `pty.deleted` | ephemeral | `{id: Pty.ID}` | PTY 被删除。 | S pty.js:L28; C space-fr0hpm76.js:L119 |
| `persistent-pty.added` | ephemeral | `{sessionID: Session.ID, terminal: PersistentPty.Info}` | 持久终端加入（带 sessionID）。 | S persistent-pty.js:L55; C space-9pwej7z4.js:L127 |
| `persistent-pty.removed` | ephemeral | `{sessionID: Session.ID, ptyID: Pty.ID}` | 持久终端移除。 | S persistent-pty.js:L56; C space-9pwej7z4.js:L200 |
| `persistent-pty.updated` | ephemeral | `{sessionID: Session.ID, terminal: PersistentPty.Info}` | 持久终端更新。 | S persistent-pty.js:L57; C space-9pwej7z4.js:L148 |
| `shell.created` | ephemeral | `{info: Shell.Info}` | shell 会话创建（后台 shell 工具等）。 | S shell.js:L40; 发布点未定位 |
| `shell.exited` | ephemeral | `{id: Shell.ID, exit?: number, status: "running"\|"exited"\|"timeout"\|"killed"}` | shell 会话结束/被杀/超时。 | S shell.js:L41; C space-3m2y12st.js:L195, L222, L447 |
| `shell.deleted` | ephemeral | `{id: Shell.ID}` | shell 会话被删除。 | S shell.js:L42; 发布点未定位 |
| `filesystem.changed` | ephemeral | `{file: string, event: "add"\|"change"\|"unlink"}` | 被监视文件 add/change/unlink。 | S filesystem.js:L7; C space-chey5mmh.js:L52, file-watch.js:L179 |
| `project.updated` | ephemeral | `{id: Project.ID, canonical: AbsolutePath, vcs?: Project.Vcs, name?: string, icon?: Project.Icon, commands?: Project.Commands, time: Project.Time, sandboxes: string[]}` | Project 信息变化（实测：创建首个 Session 时出现）。载荷 = `Project.Info`。 | S project.js:L46; 样例见 §5 |
| `worktree.updated` | ephemeral | `{projectID: Project.ID}` | Project 的 worktree 清单变化。 | S worktree.js:L39; SV options-0wjm8gvs.js:L49 |
| `worktree.resolved` | durable v1 | `{projectID: Project.ID, directory: AbsolutePath, previous: Project.ID, adopted?: Project.ID[]}` | worktree 目录解析到某 Project（durable，aggregate 为 projectID，S worktree.js:L44）。 | S worktree.js:L43; C space-re72w2zb.js:L174 |
| `vcs.branch.updated` | ephemeral | `{branch?: string}` | 当前分支变化。 | S vcs-event.js:L6; C space-93pheb9g.js:L132 |
| `installation.updated` | ephemeral | `{version: string}` | OpenCode 已更新。 | S installation-event.js:L5; SV process.js:L163 |
| `installation.update-available` | ephemeral | `{version: string}` | 有新版本。 | S installation-event.js:L11; SV process.js:L162 |
| `location.shutdown` | ephemeral | `{}` | 某 location 的缓存服务被关闭，客户端应重新校验该 location 的读取。 | S location-event.js:L4; C space-jasc1zk1.js:L83 |

#### L. TUI 与“已声明但 2.4.3 未发布”的状态事件

| 事件 | 持久性 | `data` 字段 | 触发时机 | 来源 |
|---|---|---|---|---|
| `session.status` | ephemeral | `{sessionID: Session.ID, status: SessionStatus}` | 公开清单里声明，但在 core/server/client/protocol 的 dist 中**没有任何发布点**（只有 schema 里有定义）；实测未出现。推断：2.4.3 不会发出。 | S session-status-event.js:L29-L37; 全包 grep 无发布点 |
| `session.idle` | ephemeral | `{sessionID: Session.ID}` | 同上；schema 注释标 `// deprecated`。 | S session-status-event.js:L38-L44; 全包 grep 无发布点 |
| `tui.prompt.append` | ephemeral | `{text: string}` | TUI 往输入框追加文本（给 TUI 客户端用，网关无关）。 | S tui-event.js:L8; 发布点未定位 |
| `tui.command.execute` | ephemeral | `{command: "session.list"\|"session.new"\|"session.interrupt"\|"session.background"\|"session.compact"\|"session.page.up"\|"session.page.down"\|"session.line.up"\|"session.line.down"\|"session.half.page.up"\|"session.half.page.down"\|"session.first"\|"session.last"\|"prompt.clear"\|"prompt.submit"\|"agent.cycle" \| string}` | TUI 命令。 | S tui-event.js:L9-L34; 发布点未定位 |
| `tui.toast.show` | ephemeral | `{title?: string, message: string, variant: "info"\|"success"\|"warning"\|"error", duration?: integer \| null}` | TUI toast。 | S tui-event.js:L35-L45; 发布点未定位 |
| `tui.session.select` | ephemeral | `{sessionID: Session.ID}` | TUI 切换 Session。 | S tui-event.js:L46-L51; 发布点未定位 |

### 1.3 公开流里的其它事件（4 个 + `rpc.*`）

| 事件 | 说明 | 来源 |
|---|---|---|
| `server.connected` | 每条 SSE 连接的第一帧，`data.stream` 是该流的随机 UUID。`types` 过滤时也始终放行。客户端把它缓存下来，后加入同一连接的订阅者会立刻收到它。 | SV chunks/options-yxaa9z2p.js:L17-L21；CL chunks/service-probe-5f99ddep.js:L33-L34, L60, L110-L111；PROBE |
| `experimental.space.updated` / `.deleted` / `.resync` | 只发给订阅了对应 space 的流，**不走总线**，也不在 `types` 可选列表里。网关用不到。 | S space.js:L46-L54；P groups/event.js:L22-L24, L40-L47；SV chunks/options-p1jjgjy0.js:L82-L92（`extensions`）【推断：与 `types` 的交互】 |
| `rpc.<rpcID>.<event>` | 插件 RPC 事件，`data` 是任意 JSON，`location` 必填。 | P groups/event.js:L12-L19 |

### 1.4 schema 里有、但**不会**出现在公开流的事件

`EventManifest.Definitions`（S event-manifest.js:L49）比 `ServerDefinitions` 多出以下事件；`EventFeed.publish` 用 `isOpenCodeEvent` 把它们挡在流外（SV chunks/options-p1jjgjy0.js:L57-L58）。【已验证】

- 内部/重放用：`session.usage.recorded`、`session.message.content.updated`（S session-event.js:L125-L144, L569；注释 “Internal and replay-only events are excluded from the public manifest”）。
- MCP / LSP / workspace / worktree / 服务：`mcp.tools.changed`、`experimental.mcp.subscription.changed`（S mcp-event.js:L4-L9, L43-L48）、`lsp.updated`（S lsp-event.js:L3）、`workspace.ready`/`workspace.failed`/`workspace.status`（S workspace-event.js:L10-L22）、`worktree.ready`/`worktree.failed`（S worktree-event.js:L6-L13）、`global.disposed`（S server-event.js:L4）。
- v1 遗留：`file.edited`、`command.executed`、`session.updated`、`message.updated`、`message.removed`、`message.part.updated`、`message.part.removed`、`message.part.delta`、`session.diff`、`session.error` 等（S filesystem.js:L5、legacy-event.js:L7、session.js:L443-L519）。v1 的 `message.part.*` 增量模型在 2.4.3 的公开流里**不存在**；2.4.3 用 `session.text.*` / `session.reasoning.*` / `session.tool.*`。

### 1.5 版本差异（2.4.3 与其它版本）

- dev 分支的 `session-event.ts` 多一个 `session.tool.durable`（durable，“持久化 execute 的数据，重启后接管为后台 Job”）；2.4.3 的 schema 里没有（`S/*.js` 全文无 `tool.durable`）。来源：https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/session-event.ts（2026-12-04 取全文）。【已验证】
- tag `v2.0.29` 的 `session.text.ended` 带 `state: SessionMessage.ProviderState`，2.4.3 是 `native: SessionMessage.Native`。来源：https://github.com/anomalyco/opencode/blob/v2.0.29/packages/schema/src/session-event.ts（搜索摘录，未取全文）。字段会随小版本变，升级 SDK 要重新跑一遍本清单的导出。
- 项目笔记 `docs/research/opencode-question-tool.md` 基于 2.4.1 + dev；其中 `form.*` 三个事件在 2.4.3 的 schema 一致（S form.js:L125-L127）。
﻿
## 2. `sdk.events.subscribe` 的签名与行为

### 2.1 入口与签名

- `sdk.events` 就是 Promise 客户端的 `client.event`（SDK chunks/tool-ptprt1c8.js:L41）；`sdk.event` 是已弃用别名，下个 minor 移除（SDK opencode.d.ts:L20-L26）。网关用的是 `sdk.events`（G src/host.ts:L162）。【已验证】
- 进程内传输：`OpenCode.make({ baseUrl: "http://opencode.local", fetch: host.fetch })`（SDK chunks/tool-ptprt1c8.js:L31），不开 HTTP 监听；底层请求是 `GET /api/event`，响应 `text/event-stream`，客户端按空行分帧、取 `data:` 行做 `JSON.parse`，单事件上限 16 MiB（CL chunks/service-probe-wdtvt29c.js:L13, L72-L141, L1627-L1636）。【已验证】
- 签名（CL shared-events.d.ts:L5-L17，CL promise/client.d.ts:L406）：

  ```ts
  subscribe<Type extends EventType>(options?: {
    types?: ReadonlyArray<Type>;       // 只收这些类型，server.connected 总是放行
    signal?: AbortSignal;              // 只结束当前这个订阅者
    onActivity?: () => void;           // 底层每读到一块数据（含心跳）调用一次
  }): AsyncIterable<SelectedEvent>     // 事件类型随 types 收窄；不传则是全部 104 个 + rpc.*
  ```

### 2.2 行为

| 问题 | 结论 | 来源 |
|---|---|---|
| 连接模型 | 同一个 client 上所有订阅者共享**一条**懒连接：第一次 `next()` 才建连；最后一个订阅者离开就中止连接；下一次订阅重新建连。 | CL chunks/service-probe-5f99ddep.js:L11-L49, L100-L114, L138-L141 【已验证】 |
| 按 session / location 过滤 | **不支持**。服务端是“across all server locations”，总线 `listen` 不做 location 过滤；只有 `types` 过滤，且是客户端在共享连接内做的（客户端调用 `raw.event.subscribe(undefined, …)`，没把 `types` 传给服务端）。网关必须自己按 `sessionOf(event)` 过滤（G src/sessions.ts:L67, L165）。 | P groups/event.js:L59；SV chunks/options-p1jjgjy0.js:L96-L98；CL chunks/service-probe-ffjg2v97.js:L22, service-probe-5f99ddep.js:L59-L60 【已验证】 |
| 重放 / 游标 | **没有**。订阅是 live-only；新订阅者只会收到当前 `server.connected`。官方文档同样写 “live-only, with no replay or automatic reconnection”。要补历史只能走 `sdk.message.list`（网关的 `host.messages.list`），或 durable 事件日志 `sdk.experimental.session.log({sessionID, after, follow})`（见下）。 | CL chunks/service-probe-5f99ddep.js:L110-L111；官方 https://opencode.ai/v2/docs/build/client/ 【已验证（代码）；文档页 webfetch 返回 403，内容来自搜索摘录】 |
| 断开后 | 服务端把 `/api/event` 标为 “Volatile by contract: … events during disconnection are missed”。客户端：`signal` abort 或 `return()` → 该订阅者迭代正常结束（`done:true`）；底层连接出错 → **所有**订阅者在取完已排队的事件后，`next()` 以同一个错误 reject，且**不会自动重连**，下次订阅才重新建连。网关的 `startRun` 会走 `catch` 打印 “prompt failed”（G src/sessions.ts:L74-L75）。 | P groups/event.js:L59；CL chunks/service-probe-5f99ddep.js:L20-L49, L61-L77, L115-L142 【已验证】 |
| 背压 | 客户端每个订阅者队列上限 **4096**，超出则该订阅者以 `Error("Event subscriber exceeded its 4096-event capacity")` 结束；服务端每条连接队列同样 4096（`Queue.dropping`），溢出则流以 `EventFeed.SubscriberOverflow` 失败。因此慢消费者会丢流，需要重连并重新对账。官方（最新版）文档写 “The shared source waits for active subscribers to accept each event”，与 2.4.3 的缓冲实现不同，以代码为准。 | CL chunks/service-probe-5f99ddep.js:L13, L93-L96；SV chunks/options-p1jjgjy0.js:L21-L23, L50-L55, L80 【已验证（代码）；版本差异未复验】 |
| 心跳 | 服务端每 15 s 发一行 `: heartbeat`（注释帧，不产生事件），客户端只触发 `onActivity`。 | SV chunks/options-yxaa9z2p.js:L22-L24；CL chunks/service-probe-wdtvt29c.js:L96-L97 【已验证】 |
| 同一 Session 内的顺序 | durable 事件在 `durableLocks.withLock(sessionID)` 内先提交（投影 + 可选入库）再 `notify`，`seq` 严格 +1、无空洞：实测父 Session `seq` 1…37 连续。 | C space-6cz82thb.js:L162-L255, L264-L275, L305-L310, L329-L384；SCR（seq 1…31）；PROBE 【已验证】 |
| ephemeral 与 durable 的相对顺序 | 不走锁；实测 delta 总落在对应 `started` 与 `ended` 之间，`usage.updated` 跟在 `step.ended` 之后。没有形式化保证。 | SCR L31-L36；C space-es1jgvgv.js:L162-L177 【推断】 |
| 跨 Session 的顺序 | **没有保证**：实测父 Session 的 `session.execution.succeeded` 之后，子 Session 的 `step.*`/`text.*` 才出现，两者交错。 | PROBE 【已验证】 |
| 文本增量的粒度 | `session.text.delta` / `session.reasoning.delta` 在 runner 内以 100 ms 为批合并后发出，不是逐 token。 | C space-es1jgvgv.js:L42, L126-L135 【已验证】 |

### 2.3 durable 事件日志（重放通道）

- 端点：`GET /api/experimental/session/:sessionID/log?after=<seq>&follow=<bool>`，SDK 里是 `sdk.experimental.session.log({ sessionID, after?, follow? })`，返回 durable 事件和一个 `{type:"log.synced", aggregateID, seq?}` 水位标记；`after` 是开区间（P groups/session.js:L523-L541；CL promise/client.d.ts:L40；CL promise/generated/types.d.ts:L5121-L5126；S event-log.js:L5-L17）。【已验证：类型与定义】
- 只含 durable 事件，**ephemeral（各种 `*.delta`、`form.*`、`usage.updated`、`tool.progress`）不在其中**（C space-6cz82thb.js:L449-L468 只读事件表）。
- 事件表只有在宿主配置 `events.persist` 为真时才写入（C space-6cz82thb.js:L211-L246；SV options.js:L14-L16；SV chunks/options-vnax9443.js:L168 `Bus.configured({ persist: options.events?.persist })`）。网关的 `createSdk`（G src/host.ts:L21-L30）没有设置它，所以**推断**：当前网关里该日志读不到历史事件。【推断，未运行】
- 想在重连后补齐，目前更可行的是 `sdk.message.list`（网关已有 `host.messages.list`）。

## 3. session id 字段在各事件里的位置

网关的 `sessionOf` 是 `event.data?.sessionID ?? event.data?.form?.sessionID`（G src/sessions.ts:L30）。

| 事件 | session id 的位置 | 备注 |
|---|---|---|
| 全部 `session.*`（含 execution / step / text / reasoning / tool / inbox / compaction / revert / shell / usage 等） | `data.sessionID` | durable 的这批还有 `durable.aggregateID`（同值）。S session-event.js:L27-L29, L30-L35 |
| `session.created` | `data.sessionID`；子 Session 另有 `data.parentID` | 实测子 Session 的 `parentID` = 父 id（PROBE） |
| `session.forked` | `data.sessionID`（新 Session）+ `data.parentID`（来源 Session） | S session-event.js:L161-L174 |
| `form.created` | **`data.form.sessionID`** | S form.js:L125, L102-L105 |
| `form.replied` / `form.cancelled` | `data.sessionID`（类型是普通 `string`） | S form.js:L126-L127；信封里没有 `form` |
| `permission.asked` | `data.sessionID`；权限请求本身的 id 是 `data.id` | S permission.js:L16-L30 |
| `permission.replied` | `data.sessionID`；被答复的请求 id 叫 **`data.requestID`** | S permission.js:L31-L38 |
| `persistent-pty.added/removed/updated` | `data.sessionID` | S persistent-pty.js:L55-L57 |
| `experimental.job.updated` | **`data.info.sessionID`**（发起 Job 的父 Session）；subagent 另有 `data.info.childSessionID` | S job.js:L18-L37, L54；PROBE。`sessionOf` 返回 `undefined` |
| `session.tool.progress`（`subagent` 工具） | 本身是父 Session 的事件（`data.sessionID` = 父）；子 id 在 **`data.metadata.sessionID`** | C space-mefc8v2f.js:L143；PROBE |
| `session.tool.success`（`subagent` 工具） | `data.sessionID` = 父；子 id 在 `data.metadata.sessionID` 和 `data.content[0].text` 里 | PROBE |
| `session.inbox.enqueued`（Subagent 报告） | `data.sessionID` = 父；子 id 在 `data.item.payload.metadata.childID`，并在文本 `<background-result sessionID="…">` 里 | C space-d79mgykj.js:L67-L68；PROBE |
| `tui.session.select`、`session.status`、`session.idle` | `data.sessionID` | 后两者 2.4.3 不会发出 |
| 其它（`pty.*`、`shell.*`、`mcp.*`、`project.updated`、`credential.*`、`filesystem.changed`、`vcs.*` 等） | **没有 sessionID** | `mcp.*` 用 `data.server`；`shell.*`/`pty.*` 用 `data.id` 或 `data.info.id` |

`location` 不能用来归属 Session：`session.execution.*`、`session.usage.updated`、`experimental.job.updated`、Subagent 报告的 `inbox.enqueued` 都没有 `location`（SCR L2、L16；PROBE）。其余带 `location` 的事件，其值是 Session 所在目录，子 Session 与父相同（PROBE 中 `session.created` 的 `location.directory` 一致）。

## 4. Subagent / 子 Session

### 4.1 表示方式【已验证】

- 工具名是 **`subagent`**（不是 `task`），入参 `{agent, description, prompt, model?, sessionID?}`，出参 `{sessionID, status:"running", output}`；`codemode:false`（C space-mefc8v2f.js:L48, L60-L77, L97-L102）。本网关的 `DISABLED_TOOLS` 没有禁用它（G src/workspace.ts:L7-L35），PROBE 里（应用 `DISABLED_TOOLS` 之后）`build` agent 的工具列表就是 `question`、`skill`、`subagent`。
- 子 Session = 普通 Session + `parentID`：`sessions.create({ parentID: context.sessionID, title: description, agent, model })`，创建在父的 location（C space-mefc8v2f.js:L136-L141；P groups/session.js:L143-L164）。
- 一律**后台**运行：工具立即返回 `running`，并说明“完成后会收到 `<background-result kind="subagent">` 消息”（C space-mefc8v2f.js:L49-L59, L78-L85）。父 Run 不等待子 Run。
- 子 Session 的首条 prompt 是 `"You are a subagent spawned by another session.\n" + prompt`（C space-mefc8v2f.js:L146）。
- 深度限制：`experimental.subagent_depth`，默认 1，即子 Session 里不能再起 subagent（C space-av618k0g.js:L16-L24；C space-mefc8v2f.js:L105-L109）。
- 追加指令：再次调用 `subagent` 并带上 `sessionID` 即向既有子 Session 发 prompt，要求该 Session 的 `parentID` 等于当前 Session（C space-mefc8v2f.js:L121-L125, L142-L149）。
- 后台 Job：`subagents.start(recovery)` → `jobs.start({ id: childSessionID, type:"subagent", background:true, run: execution.resume(childId) })`（C space-4gb9aqy5.js:L26-L38）；Job 状态变化由 `experimental.job.updated` 发布（C space-rs0my5hv.js:L137）。

### 4.2 父 Session 能否从事件得知子 Session 的 id、开始与结束【已验证（PROBE + 源码）】

| 时刻 | 父 Session 侧可见的事件 | 子 Session 侧事件 |
|---|---|---|
| 子 id 与“开始” | `session.tool.progress {metadata:{sessionID:<子>, status:"running"}}`；`experimental.job.updated {info:{kind:"subagent", status:"running", childSessionID, agent, description}}`；`session.tool.success {metadata:{sessionID:<子>, status:"running"}}` | `session.created {parentID:<父>, agent, title}` → `session.inbox.enqueued`（user）→ `session.execution.started` |
| 运行中 | 无（父 Run 通常已经结束） | `session.step.*`、`session.text.*`、`session.reasoning.*`、`session.tool.*`（工具事件【推断】：与父同一 runner 代码路径，PROBE 中子只产生了文本） |
| 结束 | `experimental.job.updated {status:"completed"\|"error"\|"cancelled"}`；`session.inbox.enqueued {item:{type:"synthetic", delivery:"steer", payload:{text:"<background-result kind=\"subagent\" sessionID=… state=…>…</background-result>", metadata:{source:"subagent", childID, agent, state}}}}`；随后 `session.execution.started`（唤醒）… `session.execution.succeeded` | `session.execution.succeeded` / `failed` / `interrupted`（`reason:"user"`） |

- 子 Session 的文本、reasoning、工具调用事件都能按 `data.sessionID = <子 id>` 观察到；它们走同一条 `/api/event` 流，不是单独的通道（PROBE）。
- 报告的构造与投递：子 Run 终止时 `subagentReport.prepare` 按 `completed` / `error`（`failed`）/ `cancelled`（`interrupted`）生成报告；父 Session 还存在且不在 revert 状态时，投递 synthetic inbox 项并 `wake(parentID)`，父 Session 因此开始新一轮 Run；父已被删除则只清理 Job（C space-hgcnze67.js:L35-L81；C space-d79mgykj.js:L56-L72）。
- 终止顺序：`publishTerminal(child)` → `settlement.deliver`（父 inbox + wake）（C space-bmaej5ke.js:L133-L137）。但 `experimental.job.updated(completed)` 与子 `execution.succeeded`、父 `inbox.enqueued` 的相对顺序不固定：成功样例里是“子 succeeded → 父 inbox.enqueued → job completed”，取消样例里是“job cancelled → 子 interrupted → 父 inbox.enqueued”。**判定子结束应以子 Session 自己的终止事件为准**。
- 取消：对**子 Session** 调 `session.interrupt` → 子 `session.step.failed {error:{type:"aborted", message:"Step interrupted"}}` + `session.execution.interrupted {reason:"user"}`；父收到 `job.updated(cancelled)` 和“Subagent cancelled”的 synthetic 报告并被唤醒（PROBE 2）。父 Run 自己被中断时，`settled` 会 `jobs.cancel(parent)`，并且被中断的 `subagent` 工具调用的错误消息里会追加 `(sessionID: <子>)`（C space-bmaej5ke.js:L134-L135；C space-es1jgvgv.js:L262）。【推断：父中断对运行中子 Session 的级联取消，未运行验证】
- `question` 权限：项目笔记记载 `general` agent 对 `question` 是 deny（dev 分支 S8），所以子 Session 通常不会创建 Form。【推断：2.4.3 未复验】

### 4.3 对网关的含义

- `startRun` 按 `sessionOf(event) !== sessionId` 过滤，子 Session 的事件不会混入父的发送流；但它在父 Session 的**第一个**终止事件就关闭发送流（G src/sessions.ts:L67-L69）。PROBE 里父 Run 的 `execution.succeeded` 出现时子还在跑，唤醒后的那轮 Run 只能经 `/sessions/events` 看到（G src/sessions.ts:L10-L19 的注释就是这个原因）。
- `/sessions/events` 对子 Session 同样放行：子 Session 在同一 `location.directory`，`inDirectory` 为真，`STREAMED` 里的类型会带着**子 sessionID**发给客户端（G src/sessions.ts:L137-L168）。客户端需要按 sessionID 区分，或网关需要决定是否过滤子 Session。【推断：未跑端到端】
- `sessions.list` 传了 `parentID: null`，列表里不含子 Session（G src/sessions.ts:L117）。

## 5. 一次 Run 的典型事件序列

下面的序列里：`[D]` = durable（括号内为该 Session 的 `seq`），`[E]` = ephemeral。

全局流里，一个 location 第一次被用到（PROBE 里是创建首个 Session、首次 prompt）时，会先出现一批刷新信号：server.connected → session.created → project.updated → integration.updated → provider.updated → model.updated → gent.updated → command.updated → skill.updated → rtifact.updated → websearch.updated → eference.updated → plugin.updated，之后才是该 Session 的 inbox/execution 事件。这些事件没有 sessionID，网关的 sessionOf 会把它们丢掉。

### 5.1 一次工具调用（真实样例：SCR，37 行）

用户提示后，模型先思考并调用 `write`，再调用 `edit`，最后回复文本。【已验证】

```text
[D 1]  session.inbox.enqueued        item:{type:"user", delivery:"steer"}        SCR L1
[D 2]  session.execution.started                                                  SCR L2
[D 3]  session.instructions.updated  metadata.instructions.initial=true           SCR L3
[D 4]  session.inbox.delivered                                                    SCR L4
       ── step 1 ──
[D 5]  session.step.started          agent:"build", model, started               SCR L5
[D 6]  session.step.first-token                                                   SCR L6
[D 7]  session.reasoning.started
[E]    session.reasoning.delta
[D 8]  session.tool.input.started    id:"call_0", name:"write"
[D 9]  session.reasoning.ended       text:<完整推理>
[D 10] session.tool.input.ended      text:<原始 JSON 入参>
[D 11] session.tool.called           input:{…}, executed:false
[D 12] session.step.streamed
[D 13] session.tool.success          content:[{type:"text",…}], metadata        SCR L14
[D 14] session.step.ended            finish:"tool-calls"
[E]    session.usage.updated         cost, tokens(累计)                         SCR L16
       ── step 2（edit，同构，seq 15…24）──
       ── step 3 ──
[D 25] session.step.started
[D 26] session.step.first-token
[D 27] session.text.started          ordinal:0
[E]    session.text.delta            delta:"…"
[D 28] session.text.ended            text:<完整文本>
[D 29] session.step.streamed
[D 30] session.step.ended            finish:"stop"
[E]    session.usage.updated
[D 31] session.execution.succeeded                                                SCR L37
```

要点：`session.tool.input.delta` 与 `session.tool.progress` 没有出现；`session.step.streamed` 先于 `session.tool.success`；`session.tool.input.started` 可能早于 `session.reasoning.ended`（不同内容块的事件可以交错）。

### 5.2 一次 `question` 形成 Form（PROBE）

```text
[D 1]  session.inbox.enqueued  → [D 2] session.execution.started → [D 3] session.instructions.updated → [D 4] session.inbox.delivered
[D 5]  session.step.started → [D 6] session.step.first-token
[D 7]  session.tool.input.started  name:"question"
[D 8]  session.tool.input.ended
[D 9]  session.tool.called         input:{questions:[{question, header, options[]}]}
[D 10] session.step.streamed                       ← step 在等工具，Run 保持 running
[E]    form.created   data.form:{id:"frm_…", sessionID, title:"Questions", metadata:{kind:"question", tool:{messageID, id}},
                                 fields:[{key:"q0", type:"string", options:[…], custom:true}]}
       ……宿主调用 forms.reply({q0:"A"})……
[E]    form.replied   data:{id, sessionID, answer:{q0:"A"}}
[D 11] session.tool.success  content:"User has answered your questions: …", metadata:{answers:[["A"]]}
[D 12] session.step.ended  finish:"tool-calls" → [E] session.usage.updated → 下一个 step（seq 13…）
```

要点：`form.created` / `form.replied` 都是 ephemeral，没有 `seq`；`form.created` 的 `sessionID` 在 `data.form` 内；形成 Form 期间 Run 没有任何终止事件。取消、带/不带 message 的差别见 `docs/research/opencode-question-tool.md`（`form.cancelled` 的 `data` 为 `{id, sessionID}`）。

### 5.3 一次 `subagent` 调用（PROBE，`[P]` 父 / `[C]` 子）

```text
[P] …step N: session.tool.input.started name:"subagent" → input.ended → session.tool.called{agent,description,prompt}
[P] [D 18] session.step.streamed
[C] [D 0]  session.created            parentID:<父>, agent:"general", title:"probe child", location 同父
[P] [E]    session.tool.progress      id:<call id>, metadata:{sessionID:<子>, status:"running"}
[C] [D 1]  session.inbox.enqueued     item:{type:"user", payload:{text:"You are a subagent spawned by another session.\n…"}}
[P] [E]    experimental.job.updated   info:{kind:"subagent", sessionID:<父>, childSessionID:<子>, agent:"General", status:"running"}
[P] [D 19] session.tool.success       content:"The subagent is working in the background (sessionID: …)…", metadata:{sessionID:<子>, status:"running"}
[P] [D 20] session.step.ended         → [E] session.usage.updated
[C] [D 2]  session.execution.started  → [D 3] instructions.updated → [D 4] inbox.delivered
[P] step N+1：text "launched, waiting" → [D 27] session.execution.succeeded      ← 父的第一轮 Run 结束，子还在跑
[C] [D 5…10] session.step.started / first-token / text.started / [E] text.delta / text.ended / step.streamed / step.ended → [E] usage.updated
[C] [D 11] session.execution.succeeded
[P] [D 28] session.inbox.enqueued     item:{type:"synthetic", delivery:"steer", payload:{text:"<background-result kind=\"subagent\" sessionID=… state=\"completed\" description=…>child says hi</background-result>",
                                       metadata:{source:"subagent", childID, agent:"General", state:"completed"}}}     （无 location）
[P] [E]    experimental.job.updated   info.status:"completed", time.completed
[P] [D 29] session.execution.started  ← 父被唤醒，新的一轮 Run
[P] [D 30] session.inbox.delivered → step.started … text.* … step.ended → [E] usage.updated
[P] [D 37] session.execution.succeeded
```

取消变体（PROBE 2，在子 Run 进行中对**子**调用 `session.interrupt`）：

```text
[C] session.step.started → [D 6] session.step.failed {error:{type:"aborted", message:"Step interrupted"}}
[P] [E] experimental.job.updated  status:"cancelled"
[C] [D 7] session.execution.interrupted {reason:"user"}
[P] [D 28] session.inbox.enqueued synthetic  …state="cancelled">Subagent cancelled</background-result>
[P] [D 29] session.execution.started … → session.execution.succeeded
```

PROBE 的做法（便于复现）：本机起一个 OpenAI 兼容的假服务，按请求里的 user/tool 消息决定回什么——无工具结果时返回 `question` 的 tool call，有 1 条工具结果时返回 `subagent` 的 tool call，其余返回文本，子 Session 的请求以“You are a subagent spawned by another session.”识别；`createHost({isolatedHome, providers, tools: DISABLED_TOOLS, databasePath})` 全放进临时目录；先 `events()` 订阅，再 `sessions.create` / `sessions.prompt`，`form.created` 到来时调用 `forms.reply`。`.scratch/tool-event-probe.ts` 是仓库里同类脚本的前身。
PROBE 2 是同一脚本的变体：子 Session 的模型响应延迟 8 s，子 Run 开始 0.8 s 后对**子 Session** 调 host.sessions.interrupt。两次探针各跑了一次，没有做重复性统计。

## 6. 网关目前没有处理、但可能有用的事件

网关实际消费的是：`session.execution.{started,succeeded,failed,interrupted}`、`session.text.delta`、`session.reasoning.delta`、`session.tool.{input.started,called,success,failed}`（G src/sessions.ts:L6-L19）；发送流（`startRun`）则转发该 Session 的**全部**事件直到第一个终止事件。`src/forms.ts` 不订阅事件，只通过 `host.forms.list/reply/cancel` 读写 Form 注册表。

| 事件 | 价值 | 备注 |
|---|---|---|
| `form.created` / `form.replied` / `form.cancelled` | 唤醒后的 Run（无发送流）里创建的 Form 能实时推给客户端 | **缺口**：它们不在 `STREAMED` 里（G src/sessions.ts:L11-L19, L164），`/sessions/events` 会丢掉；目前只能靠历史页里的待答 Form（playground `chat.ts` L133-L134）。【推断：未跑端到端】 |
| `session.step.failed`、`session.retry.scheduled`、`session.execution.failed.data.error` | 向用户展示 provider 报错/重试进度 | `error:{type, message, status?, retryAfterMs?}` |
| `experimental.job.updated` | 显示 Subagent 的运行/完成/取消，拿到 `childSessionID` | `sessionOf` 取不到它的 sessionID（在 `data.info.sessionID`） |
| `session.tool.progress` | 拿到子 Session id；长工具的进度元数据 | ephemeral |
| `session.inbox.enqueued` / `session.inbox.delivered` | 精确标出“这条用户消息从哪里开始被处理”，识别 Subagent 报告触发的 Run | `delivered` 表示收件箱项已被 Run 取走（S session-event.js:L179-L183），可据此切分“哪条消息的回复”【推断】 |
| `session.text.ended` / `session.reasoning.ended` | 带完整文本，delta 丢失（重连、背压）后可对账 | delta 是 ephemeral，不可重放 |
| `session.step.ended` / `session.usage.updated` | 用量与成本计量 | `tokens:{input, output, reasoning, cache:{read,write}}` |
| `permission.asked` / `permission.replied` | 若某工具权限为 `ask`，Run 会挂起等待批复；网关目前没有 permission 的处理路径 | 挂起行为见项目笔记 `opencode-question-tool.md`；2.4.3 默认 agent 的权限未逐项核对【未验证】 |
| `mcp.status.changed` | MCP 连接状态变化（含 needs_auth、断开）无需轮询 | 载荷只有 `server`，状态仍要 `mcp.list` |
| `session.renamed` | 自动生成标题后刷新列表 | |
| `session.compaction.started/ended/failed` | 长对话压缩中的 UI 提示 | |
| `session.deleted` / `session.archived` | 多端一致 | |
| `location.shutdown` | 提示该 location 的缓存已失效，应重新读取 | |

不要指望的事件：`session.status`、`session.idle`（在 `types` 列表里，但 core/server/client/protocol 的 `dist` 里没有任何发布点）、`session.tool.input.delta`（runner 没有发布点）。Run 状态请继续用 `session.execution.*`（另有 `sdk.session.active()`）。

另外：`host.ts` 里 `sdk.session.*` 用的是已弃用别名，应为 `sdk.sessions.*`（SDK opencode.d.ts:L20-L26）；这不影响事件。

## 7. 未验证 / 推断汇总

1. 【推断】`experimental.session.log` 在本网关配置下读不到历史（`events.persist` 默认关）；没有实际调用。
2. 【推断】子 Session 的工具调用事件（PROBE 里子只产生了文本）与父同路径；`general` agent 在 2.4.3 对 `question` 的权限未复验。
3. 【推断】父 Run 被中断时对运行中子 Session 的级联取消；只实测了直接中断子 Session。
4. 【推断】`form.*` 在 `/sessions/events` 被丢弃的实际用户可见效果（只读了 `STREAMED` 与 playground 代码，没跑端到端）。
5. 【推断】子 Session 事件经 `/sessions/events` 带子 sessionID 发给客户端后，playground 的处理方式未读。
6. 【未验证】`session.execution.interrupted` 的 `superseded`、`inactivity` 触发条件；`shutdown` 之后“重启续跑”只依据项目笔记。
7. 【未验证】下列事件的发布点未在 core/server/client 的 `dist` 里定位（schema 里有定义）：`session.moved`、`mcp.resources.changed`、`credential.updated`、`credential.switched`、`artifact.updated`、`shell.created`、`shell.deleted`、`tui.*`、`project.updated`（实测会出现，见 PROBE）。
8. 【未验证】`experimental.space.*` 与 `types` 过滤的交互；`rpc.*` 的实际发布方。
9. 【未验证】官方 v2 文档（最新版）所述 “waits for active subscribers to accept each event” 是否对应后续版本的实现；2.4.3 以代码为准。
10. 【未验证】`opencode.ai` 文档页本身（webfetch 403）；文档内容仅来自搜索结果摘录。
11. 【未验证】事件在高并发下的相对顺序（多 Session 同时运行）；只在单 Session + 单子 Session 的场景下跑过。

## 8. 其它来源

| 来源 | 用途 |
|---|---|
| https://opencode.ai/v2/docs/build/client/ | 订阅语义：共享懒连接、live-only、无重放/自动重连、`types` 过滤、`server.connected`（搜索摘录） |
| https://opencode.ai/v2/docs/build/sdk | `@opencode/sdk` 是进程内宿主，`opencode.events.subscribe()`；`sessions`/`events` 别名（搜索摘录） |
| https://opencode.ai/docs/server | `GET /api/event` 说明 “Volatile by contract”、各事件字段表（搜索摘录） |
| https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/session-event.ts | dev 分支会话事件定义（已取全文）；与 2.4.3 的差别见 §1.5 |
| https://github.com/anomalyco/opencode/blob/v2.0.29/packages/schema/src/session-event.ts | v2.0.29 的字段差异（搜索摘录） |
| `package.json` 的 `repository` | `@opencode/sdk@2.4.3` 对应 `anomalyco/opencode` 的 `packages/sdk`、`packages/schema` |
| `docs/research/opencode-question-tool.md` | `form.*`、`question` 挂起/恢复/取消的源码研究（2.4.1 + dev） |
| `.scratch/tool-events.jsonl`、`.scratch/tool-event-probe.ts` | 仓库内唯一的真实事件样例（假模型） |


