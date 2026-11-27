# OpenCode `question` 工具：挂起与恢复机制

- 研究对象：OpenCode 内置 `question` 工具（工具名 `question`）
- 源码来源：
  - dev 分支（git tree SHA `bcd14570020e0619aaf450bbe974898e12cadebb`）的 raw 文件，行号为下载后在内存中检索得到。
  - 本地已安装的 `2.4.1` 发布包，位于 `bv-agent/node_modules/.pnpm/` 下。顶层 `node_modules/@opencode` 只有 `sdk` 符号链接，其它依赖都在 `.pnpm` 中。
  - 两者对本研究涉及的文件做了抽查，关键字符串、行为和行号一致（见「来源」）。
- 标记：【已验证】= 读过源码、类型定义或测试；【推断】= 由代码推出，未运行验证。
- 本研究未启动 OpenCode 服务，也未发起任何模型调用。

## 摘要

- **挂起点**：`question` 工具的 `execute` 调用 `Form.Service.ask(...)`。`ask` 为该表单创建一个 `Deferred` 并 `Deferred.await`，工具 fiber 停在这里。step 对所有工具 fiber 执行 `Fiber.awaitAll`，因此整个 run 不会继续。【已验证】
- **恢复点**：宿主调用 `POST /api/session/{sessionID}/form/{formID}/reply`，body 为 `{"answer": {"q0": "...", "q1": ["..."]}}`。服务端 `Form.reply` 校验后执行 `Deferred.succeed`。工具返回 `{answers}`，并把 `User has answered your questions: ...` 这段文字作为 tool result 交给模型。【已验证】
- **取消**：`DELETE /api/session/{sessionID}/form/{formID}?message=...`。带 `message` 时工具以 `ToolFailure` 失败，模型侧收到错误文字。不带 `message` 时工具 `Effect.die(CancelledError)`，经 `executeTool` 转为 decline，step 随后执行 `Effect.interrupt`。代码路径【已验证】，最终 run 状态【未验证】。
- **事件**：`form.created`、`form.replied`、`form.cancelled`，均为 ephemeral，经 `GET /api/event` SSE 推送。`sessionID` 位置：created 在 `data.form.sessionID`，replied 与 cancelled 在 `data.sessionID`。【已验证】
- **无超时**：pending 表单的 TTL 为 `Duration.infinity`。代码中没有断连处理，断开 SSE 或 HTTP 不会取消表单。只有显式取消、用户 interrupt、location 关闭等路径会结束挂起。超时与断连的结论为【已验证（TTL）/【推断】（断连）】。
- **SDK**：2.4.1 的 Promise 客户端上有 `sessions.form.{list,create,get,reply,cancel}`，其中 `sessions` 即 `client.session`。2.4.1 的公开 d.ts 没有 `host.fetch`，也没有 `question` 或 `forms` 顶层命名空间。【已验证】

探针观察对照：`form.created`、`data.form` 的 `id/sessionID/title/metadata.kind/metadata.tool/fields[]` 与源码一致。需要补充两点：(1) replied 与 cancelled 的 `sessionID` 在 `data` 顶层，不在 form 内；(2) 事件信封自带的可选 `metadata`（事件级）与 `data.form.metadata`（表单级）是两层，不要混淆。【已验证】

## 调用流程

1. **模型发起调用。** 工具入参为 `{questions: Question.Prompt[]}`，数组非空。每个 prompt 含 `question`、`header`、`options[{label, description}]`，可选 `multiple`。【已验证】[S1 L23–25; S4 L18–21]
   - 工具由插件 `opencode.tool.question` 注册，`options.codemode = false`。[S1 L48–53]
   - 2.4.1 中该插件位于内置插件数组 `pre` 中。[I2 model-resolver-5z24wm46.js L553–597, L583]
2. **step 为每个工具调用起 fiber。** 工具在独立 fiber 中执行，`executeTool` 的结果经 `SessionModelRequest.executeTool` 处理。【已验证】[S5 L121–131, L160–165]。`executeTool` 会把 die 形式的 `DeclinedError` 或 `CancelledError` 转为 typed failure。【已验证，2.4.1 代码；dev 的 `model-request.ts` 未读】[I2 model-resolver-p6as803f.js L289–292]
3. **权限断言。** 工具先执行 `permission.assert({action: "question", resources: ["*"], ...})`。allow 时立即返回；deny 时失败为 `Permission denied: question`；ask 时还会有第二个挂起点（`Deferred.await(item.deferred)`，同样阻塞 run）。【已验证】[S1 L63–69; S7 L286–305]
4. **创建表单并挂起。** `forms.ask({sessionID, title: "Questions", metadata: {kind: "question", tool: {messageID, id}}, fields})`，字段 key 为 `q0..qN`，`custom: true`。【已验证】[S1 L72–85, L117–130]
   - `Form.ask` 在 `uninterruptibleMask` 中执行：`create` 生成 `frm_` 开头的 ID，校验字段，写入 `state: pending` 的 entry，其中 `deferred: Deferred.make()`，然后发布 `form.created`，最后 `Deferred.await(entry.deferred)`。【已验证】[S2 L124–160; S3 L8–14]
   - `Effect.onInterrupt(() => cancel(form.id))` 保证被中断时表单被取消。【已验证】[S2 L157–158]
5. **step 等待工具。** provider 流结束后，step 执行 `Fiber.awaitAll(fibers)`。表单未被回复时该 await 不返回，因此 step、以及所在的 session run，都保持运行。【已验证（代码）】[S5 L186–192]。run 在 `session.active` 中仍显示为 running，【推断】。
6. **宿主回复。** 宿主调用 `POST /api/session/{sessionID}/form/{formID}/reply`，body 为 `{answer}`。【已验证】[S12 L850–856; S13 L692–706]
   - handler 先经 `requireOwnedForm` 检查表单确实属于该 session，否则 404。【已验证】[S13 L45–49]
   - `Form.reply` 依次检查：表单存在；状态为 pending（否则 `AlreadySettledError`）；`validateAnswer` 通过。`validateAnswer` 拒绝未知 key，并检查类型与必填项。`custom: true` 允许任意自由文本。【已验证】[S2 L180–196, L235–252]
   - 通过后发布 `form.replied`，写入 answered 状态，并执行 `Deferred.succeed(entry.deferred, next)`。【已验证】[S2 L188–194]
7. **工具恢复并组装结果。** `state.status === "answered"` 时，`output = {answers}`。`answers[i]` 取自 `answer["q{i}"]`：缺失为 `[]`，数组原样保留，其它类型转为 `[String(value)]`。`content` 为 `toModelContent(...)` 的字符串，`metadata = {answers}`。【已验证】[S1 L96–108, L38–46]
   - 返回给模型的文字形如：`User has answered your questions: "Q"="A, B", "Q2"="Unanswered". You can now continue with the user's answers in mind.`【已验证】[S16 L169]
8. **run 继续。** 工具 fiber 结束后，step 汇总工具结果，返回 `Outcome.Completed({needsContinuation})`，其中 `needsContinuation = !endsTurn && toolChoice !== "none" && record.needsContinuation`。【已验证】[S5 L334–337]。随后 runner 发起下一次模型请求。【推断：未读 runner 主循环】
9. **取消路径 A：带 message。** `DELETE .../form/{formID}?message=...` 调用 `Form.cancel`，发布 `form.cancelled` 并 `Deferred.succeed(cancelled{message})`。工具执行 `Effect.fail(new ToolFailure({message}))`，即 model 侧的工具错误。【已验证】[S1 L93–94; S2 L199–212]。模型随后继续、step 不中断。【推断：依据源码注释与 step 的 `Tool.Error` 分支】
10. **取消路径 B：无 message。** 工具执行 `Effect.die(new CancelledError())`。【已验证】[S1 L95]。`executeTool` 将其转为 typed failure，step 将其归为 decline，并写入 `aborted` 类工具结果，消息为 `The user dismissed this question`。【已验证】[S5 L268–276]。随后 step 执行 `return yield* Effect.interrupt`。【已验证】[S5 L327–329]。最终 run 的终态【未验证】，见「未知与未验证」第 2 条。
11. **用户 interrupt。** `POST /api/session/{id}/interrupt` 调用 `SessionExecution.interrupt(id, "user")`。【已验证】[S6 L185–188]。step 的 `stopTools` 对等待 `context.cancel` 的工具调用 `trigger()`。`question` 不等待 `cancel`，`trigger()` 返回 false，因此直接 `Fiber.interruptAll`。【已验证】[S5 L112–118, L385–409]。`Form.ask` 的 `onInterrupt` 随后调用 `cancel(form.id)`，发布 `form.cancelled`。【已验证】[S2 L157–158, L199–210]
12. **location 关闭。** `Form` 服务是 location 节点（`makeLocationNode`），其 finalizer 会取消所有 pending 表单。【已验证】[S2 L215–233]。step 对 location 关闭的 decline 使用文字 `Interaction cancelled because the location shut down`。【已验证】[S5 L268–273]

## 事件与接口

| 名称 | 方向 | 载荷（关键字段） | 来源 |
|---|---|---|---|
| `form.created` | 服务端 → 宿主，经 SSE `GET /api/event` | 信封 `{id, created, type, location?, metadata?, data: {form}}`。`data.form = {id, sessionID, title: "Questions", metadata: {kind: "question", tool: {messageID, id}}, fields[]}`。每个字段 `{key: "q{i}", title: header, description: question, type: string 或 multiselect, options[{value, label, description}], custom: true}`。【已验证】 | S3 L173, L136–147; S2 L145; S9 L524–544; S1 L117–130; S10 L70; S11 L61–70; I4 form.js L125; I5 shared-events L1194 |
| `form.replied` | 同上 | `data = {id, sessionID, answer}`。【已验证】 | S3 L174; S2 L188–192; I4 form.js L126 |
| `form.cancelled` | 同上 | `data = {id, sessionID}`。【已验证】 | S3 L175; S2 L208; I4 form.js L127 |
| `GET /api/session/{sessionID}/form` | 宿主 → 服务端 | 返回 `{data: Form.Info[]}`，仅列 pending。若 session 无 live 实例，返回 `[]`。【已验证】 | S12 L804–817; S13 L653–656; S14 L36–40 |
| `GET /api/session/{sessionID}/form/{formID}` | 宿主 → 服务端 | 返回 `{data: Form.Detail}`，其中含 `state`（pending、answered 或 cancelled）。【已验证】 | S12 L835–848; S13（`session.form.get` handler，未测量行号） |
| `POST /api/session/{sessionID}/form` | 宿主 → 服务端 | 宿主可自建表单，payload 为可选 `id`、`title`、`metadata`、`fields`。【已验证】 | S12 L97–101, L819–833 |
| `POST /api/session/{sessionID}/form/{formID}/reply` | 宿主 → 服务端 | body `{answer: Record<string, string 或 number 或 boolean 或 string[]>}`。成功返回 204。错误类型为 `FormAlreadySettledError`、`FormInvalidAnswerError`、`FormNotFoundError`、`SessionNotFoundError`。【已验证】 | S12 L850–865; S13 L692–706 |
| `DELETE /api/session/{sessionID}/form/{formID}?message=` | 宿主 → 服务端 | query `message` 可选，表示未回答的原因，会传给提问方。成功返回 204。【已验证】 | S12 L866–880; S13 L708–720 |
| SDK `opencode.sessions.form.list({sessionID})` | 进程内 | 同 HTTP list。【已验证：类型与方法名】 | I5 client.d.ts L272–277; S15 L68 |
| SDK `opencode.sessions.form.get({sessionID, formID})` | 进程内 | 返回 `FormDetail`。【已验证：类型】 | I5 client.d.ts L272–277 |
| SDK `opencode.sessions.form.create({sessionID, title, fields, id?, metadata?})` | 进程内 | 返回 `FormInfo`。【已验证：类型】 | I5 client.d.ts L272–277 |
| SDK `opencode.sessions.form.reply({sessionID, formID, answer})` | 进程内 | 返回 `Promise<void>`。【已验证：类型】 | I5 client.d.ts L276 |
| SDK `opencode.sessions.form.cancel({sessionID, formID, message?})` | 进程内 | 返回 `Promise<void>`。【已验证：类型】 | I5 client.d.ts L277 |
| SDK `opencode.events.subscribe(...)` | 进程内 | 订阅事件流。【已验证：方法存在；调用细节未验证】 | I5 client.d.ts L371; S15 L69 |
| `permission.asked`（仅 question 权限为 ask 时） | 服务端 → 宿主 | `Permission.Request`。【已验证：发布点】 | S7 L259–275 |

## 未知与未验证

1. 【未验证】runner 主循环如何消费 `needsContinuation` 并发起下一次模型请求。未读 `runner/index.ts`、`llm.ts`、`publish-llm-event.ts`。
2. 【未验证，有风险】无 message 的取消会让 step 执行 `Effect.interrupt`（S5 L327–329）。而 `terminal()` 在没有用户原因时把 interrupt 记为 `reason: "shutdown"`（S6 L50–53）。`shutdown` 分支会保留 claim 并在下次启动时续跑（S6 L161–165）。也就是说，一次"用户取消"可能被当成 shutdown 处理。**需要运行验证。**
3. 【推断】断开 SSE 或 HTTP 连接不会取消表单。代码中没有相关处理。SSE 的 `event.subscribe` 明确声明为 volatile，断开期间事件会丢失（S11 L69），因此宿主重连后应调用 `GET .../form` 重新获取 pending 列表。
4. 【未验证】服务重启后 pending 表单的状态。表单保存在内存中（S14 L36 注释），`form.list` 对非 live session 返回 `[]`。重启后待答表单是否丢失、run 如何恢复（claim 机制），未追踪。
5. 【推断】无人值守（automation 等）场景：question 工具没有 `Permission.Unattended` 分支（S1 全文）。若 question 权限为 allow，表单会一直 pending，直到被显式取消。
6. 【未验证】permission 为 ask 时的 reply 路由。本文只确认了 `GET /api/session/{id}/permission` 列表（session.md 文档），未读 `protocol/groups/permission.ts`。
7. 【未验证】用户侧 JSON 配置键。agent 权限的配置入口（`config/plugin/agent.ts`）未读。已验证的仅是 Ruleset 结构 `{action, resource, effect}`（S16 测试与 session 文档中的 `Permission.Rule`）。
8. 【未验证】HTTP 错误码的数字映射（如 `FormNotFoundError` 对应 404）。仅确认 client 生成代码中声明的状态码列表：reply 为 400/401/404/409，cancel 为 400/401/404/409（I5 client 生成代码）。
9. 【未验证】进程内 SDK 调用的 `events.subscribe` 是否能在无网络的 in-process 模式下收到 `form.created`。路径相同（同一 router），但未运行。
10. 【未验证】2.4.1 的 Promise 客户端 JS 实现（HTTP 路径与 body）。HTTP 路径以 dev 分支的生成代码为准，2.4.1 的 `client.js` 未读。
11. 【已验证的版本差异】dev 的 `packages/sdk/src/promise.ts` 含 `createWithHost`，返回 `{host, sdk}`。2.4.1 的 `promise.d.ts` 只导出 `create`。因此 `host.fetch` 在 2.4.1 中不是公开 API。`EmbeddedHost.Interface.sessions`（`host.d.ts` L30）是内部 `Session.Service`，与 Promise 客户端的 `sessions` 别名不是同一个东西，不要混淆。
12. 【未验证】2.4.1 与 dev 的逐行差异。本研究只做了关键符号与行为的抽查。
13. 【未验证】工具 description 中 "Type your own answer" 的自动追加逻辑（`custom: true`）已在字段层体现，但未读 tool registry 的 description 合成代码。
14. 未运行任何 OpenCode 服务器或模型调用；所有结论基于源码、类型与测试静态阅读。

## 来源

dev 分支源码（`https://raw.githubusercontent.com/anomalyco/opencode/dev/<path>`），行号为下载后在内存中检索得到：

| ID | 路径 / URL | 使用的行范围 |
|---|---|---|
| S1 | `packages/core/src/tool/plugin/question.ts` | L10（name）、L12–21（description）、L23–29（Input/Output）、L32–36（CancelledError）、L38–46（toModelContent）、L48–115（Plugin、execute）、L117–130（toField） |
| S2 | `packages/core/src/form.ts` | L8（RETENTION）、L104–160（layer、create、ask 的 Deferred）、L113–114（timeToLive）、L168（list）、L180–196（reply）、L199–212（cancel）、L215–233（close、node）、L235–252（validateAnswer）；validateField 在同文件后半部分 |
| S3 | `packages/schema/src/form.ts` | L8–14（ID，frm_ 前缀）、L136（Info）、L149（Answer）、L152–158（State）、L168（Reply）、L173–177（Created、Replied、Cancelled、Event） |
| S4 | `packages/schema/src/question.ts` | L1–23（Prompt L18、Answer L21） |
| S5 | `packages/core/src/session/runner/step.ts` | L82、L104–131（toolRuns、stopTools、executeTool）、L160–165（tool fiber forkScoped）、L186–192（awaitAll、classifyToolExits）、L268–276（decline 消息）、L327–329（declines → interrupt）、L334–337（needsContinuation）、L352–375（classifyToolExits）、L377（COOPERATIVE_STOP）、L385–409（makeCancel） |
| S6 | `packages/core/src/session/execution.ts` | L50–53（terminal）、L105–115（drain）、L156–165（settled，shutdown 分支）、L185–188（interrupt） |
| S7 | `packages/core/src/permission.ts` | L208–240（evaluateInput，unattended）、L259–275（create，Asked 发布）、L286–305（assert，Deferred.await） |
| S8 | `packages/core/src/plugin/agent.ts` | L56–61（build：question allow）、L63–70（general：question deny）、L74–92（explore：`*` deny） |
| S9 | `packages/core/src/bus.ts` | L494–496（ephemeral 分支）、L524–544（makePayload 信封）、L547–555（publish） |
| S10 | `packages/schema/src/event-manifest.ts` | L56–88（Form 事件进入 ServerDefinitions） |
| S11 | `packages/protocol/src/groups/event.ts` | L61–70（`event.subscribe`，volatile 说明在 L69） |
| S12 | `packages/protocol/src/groups/session.ts` | L97–101（FormCreatePayload）、L804–880（form 端点：list、create、get、reply、cancel） |
| S13 | `packages/server/src/handlers/session.ts` | L45–49（requireOwnedForm）、L653–656（form.list）、L692–706（form.reply）、L708–720（form.cancel） |
| S14 | `packages/server/src/middleware/form-location.ts` | L27–41（global 与 live 检查，注释在 L36） |
| S15 | `packages/sdk/src/promise.ts` | L26–33（Interface）、L34–76（createWithHost）、L68–69（sessions、events 别名）、L77–79（create） |
| S16 | `packages/core/test/tool-question.test.ts` | L101–128（catalog deny 时工具不出现）、L130–180（答案与 content 断言）、L239–258（dismissal 测试） |
| S17 | `packages/core/src/plugin/skill/opencode/api/session.md`（文档） | 章节：`GET /api/session/{sessionID}/form`、`GET .../form/{formID}`、`POST .../form/{formID}/reply`、`Form.State`、`Permission.Ruleset` |
| S18 | `packages/client/src/promise/generated/client.ts` | `session.form` 段（以方法名定位，未测量行号） |
| S19 | `https://api.github.com/repos/anomalyco/opencode/git/trees/dev?recursive=1` | 用于定位文件路径，tree SHA `bcd14570020e0619aaf450bbe974898e12cadebb` |

已安装 2.4.1 发布包（`C:\Users\daneding\projects\bv-agent\node_modules\` 下，`I2`、`I4`、`I5` 位于 `.pnpm`）：

| ID | 路径 | 使用的行范围 |
|---|---|---|
| I1 | `node_modules/@opencode/sdk/dist/promise.d.ts`、`opencode.d.ts`、`index.d.ts`、`contracts.d.ts`、`chunks/workerd-sckrd92p.js` | promise.d.ts L1–26；opencode.d.ts L1–7；index.d.ts L1–5；contracts.d.ts L18；workerd-sckrd92p.js L38–39（`sessions: client.session`、`events: client.event`） |
| I2 | `node_modules/.pnpm/@opencode+core@2.4.1_@ai-sd_06f3bfb8e7497e3391632d59cef38384/node_modules/@opencode/core/dist/chunks/` 下 `model-resolver-q2t5j80x.js` | L45（CancelledError）、L54–115（Plugin63）、L66–84（execute） |
| I2 | 同上：`model-resolver-ff7a00ak.js` | L37（RETENTION）、L89（timeToLive）、L113（Created）、L121（onInterrupt）、L141、L147（reply）、L157、L159（cancel） |
| I2 | 同上：`model-resolver-d7ftbjfm.js` | L128–131（awaitAll）、L174（decline 文字）、L253（COOPERATIVE_STOP）、L267（trigger） |
| I2 | 同上：`model-resolver-p6as803f.js` | L289–292（executeTool 转换 die 为 typed failure） |
| I2 | 同上：`model-resolver-5z24wm46.js` | L126（import Plugin63）、L553–597（`var pre = [...]`）、L583（Plugin63） |
| I2 | 同上：`model-resolver-0bxhzfyq.js`、`model-resolver-s25venn0.js` | 0bxhzfyq L43（question allow）；s25venn0 L68（allow）、L74（general deny） |
| I3 | `node_modules/.pnpm/@opencode+server@2.4.1_@ai-_a28a1231636355d1e18e6b9f5ec80e1e/node_modules/@opencode/protocol/dist/groups/session.js` | L515–569（form 端点） |
| I3 | 同上 server 包的 `dist/**/workerd-dqfyxmp4.js`（文件名确认，完整子路径未记录） | L54（requireOwnedForm）、L325–340（session.form.reply、cancel handler） |
| I4 | `node_modules/.pnpm/@opencode+server@2.4.1_@ai-_a28a1231636355d1e18e6b9f5ec80e1e/node_modules/@opencode/schema/dist/form.js` | L124–127（Reply、Created、Replied、Cancelled） |
| I5 | `node_modules/.pnpm/@opencode+client@2.4.1_effect@4.1.0/node_modules/@opencode/client/dist/promise/client.d.ts` | L272–277（session.form 类型）、L371（subscribe） |
| I5 | 同上：`dist/chunks/shared-events-99sx9v8v.js` | L64–70（formRequestOptions）、L247–257（settleForm）、L1136–1137（replied、cancelled）、L1194（created）、L1771、L1774（reply、cancel 包装） |
