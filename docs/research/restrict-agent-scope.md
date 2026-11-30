# 限制 bv-agent 回答范围：可选方案与推荐

- 研究问题：如何让 bv-agent 只回答特定领域的问题，拒绝范围外的问题。
- 版本基线：`@opencode/sdk@2.4.1`（`package.json` L21）。已安装包位于 `node_modules/.pnpm/`，下文简称 N 系列来源。
- 标记：【已验证】= 读过源码或类型定义；【推断】= 由代码推出，未运行；【未验证】= 未读或未运行。
- 本研究未启动 OpenCode 服务，也未发起任何模型调用。
- 官方文档不可达：`https://opencode.ai/docs/*` 返回 403，`raw.githubusercontent.com` 上的文档路径返回 404。配置字段名以 schema 为准。

## 摘要

- **现状没有任何域限定。** 网关创建 Run 只传 `directory` 与 `model`，发送消息只传 `text` 与 `files`，不传 agent、system 或 permissions。【已验证】R2 L110、L75；R1 L165–170
- **系统提示的唯一注入点是隔离目录的全局 AGENTS.md**（身份设定，R1 L44–53）。OpenCode 把它作为 system 的一部分发给模型。【已验证】N8 `k6x035e5` L55；`p6as803f` L86
- **话题无法用权限或工具规则表达。** 权限 action 是工具与资源类（N7 `config.d.ts` L58–74），没有话题维度。工具已全部禁用（R5 L8–36），模型只能输出文本。【已验证】
- **唯一能阻止（而非劝阻）请求的位置是网关自己的代码**，即 `sessions.ts` 的 `send()`，在调用 `host.sessions.prompt` 之前。插件 hook 的回调不能声明失败（N5 L8、N4 L9–10），无法用 hook 拒绝请求。【已验证】
- **推荐分层：** ①网关前置分类门，被拒的消息不进入 Agent；②全局 AGENTS.md 追加范围规则，覆盖分类器漏判时的回答方式；③保留 `DISABLED_TOOLS`，并在个人 Skill 上线前处理 `skill` 工具的风险。升级路径见第 4 节。

## 1. 现状：注入点与约束

| 位置 | 现状 | 证据 |
|---|---|---|
| 创建 Run | `create(userId)` 只传 `directory` 与 `model` | 【已验证】R2 L107–112 |
| 发送消息 | `host.sessions.prompt({sessionId, text, files})`，转发到 `sdk.sessions.prompt`，无 agent 字段 | 【已验证】R2 L75；R1 L169–170 |
| 身份与语言 | `isolate()` 把 AGENTS.md 写入 `host-home/.config/opencode/` | 【已验证】R1 L37–53 |
| 隔离目录 | 固定 `HOME`、`XDG_CONFIG_HOME` 等，使 OpenCode 读取的全局配置与 AGENTS.md 就是这份 | 【已验证】R1 L54–62 |
| 全局配置 | 写 `opencode.jsonc`（`providers` 与 `tools: false`）；ADR 0001 指出 OpenCode 会读取全局配置，网关须显式控制 | 【已验证】R1 L40–43；R8 L3 |
| 工具 | `DISABLED_TOOLS` 禁用 bash、edit、webfetch 等；E2E 断言模型只见 `question` 与 `skill` | 【已验证】R5 L8–36；R6 L14（需 `E2E=1` 才执行，R6 L18） |
| Workspace 配置 | 只写 `mcp`，不写 agent 或 permissions | 【已验证】R5 L59–66 |
| 个人 Skill | 计划中：用户上传 `SKILL.md` 并同步进 `.agents/skills/`，尚未实现 | 【已验证】R9 L9、L26；R7 L43 |

## 2. OpenCode 机制（已验证的类型与源码）

| 机制 | 作用 | 证据 |
|---|---|---|
| agent 配置 | 顶层 `default_agent`、`agents.<id>` 含 `system`、`mode`、`permissions`、`disabled` | 【已验证】N7 `config.d.ts` L38、L75；`config/agent.d.ts` L24–31 |
| agent 配置的生效 | `default_agent` 写入默认 agent；`agents.<id>.system` 覆盖 agent 的 system；顶层 `permissions` 追加到每个 agent | 【已验证】N8 `ntajyxwt` L83–87、L99、L110 |
| 默认 agent 解析 | 配置的默认 agent 若非 subagent 且非 hidden，则使用它；否则依次回退到 `build`、第一个可选 agent | 【已验证】N8 `gxpkg6sz` L32、L41–50 |
| system 组装 | `agent.system` 有值则替换默认基础提示（`make29`），之后追加 `initial`（指令文件，含 AGENTS.md） | 【已验证】N8 `p6as803f` L84–86 |
| 全局 AGENTS.md | 读取 `global.config/AGENTS.md`；`project`、`global`、`claude` 三个发现开关默认均为 true | 【已验证】N8 `k6x035e5` L55；`67427cvw` L95–97 |
| `context` 钩子 | 每次请求前可对 `event.system` 做 push 或 splice；内置 identity 插件就是这样插入模型身份 | 【已验证】N3 `effect/session.d.ts` L37–43、L199–200；N8 `0ehd4f6q` L32–36 |
| 进程内插件 | `OpenCode.create({plugins})` 直接接受插件对象；插件形态为 `{id, setup(ctx)}` | 【已验证】N1 `promise.d.ts` L16；N6 `promise/plugin.d.ts` L63–65；R10 |
| hook 失败类型 | promise 版回调返回 `Promise<void> \| void`；effect 版 Failures 默认 `never`。hook 不能声明式拒绝请求 | 【已验证】N5 `promise/registration.d.ts` L8–9；N4 `effect/registration.d.ts` L9–10 |
| 权限求值 | 规则按 `findLast` 匹配，无匹配时默认 `ask`；无人值守时 `ask` 转为 `deny` | 【已验证】N8 `qsqyaba3` L112–120、L188–196 |
| 权限钩子 | `permission.hook("evaluate")` 可改写判定 | 【已验证】N4 `effect/permission.d.ts` L19–21；N8 `4v38d7g0` L105 |
| 托管策略 | `policies` 的 action 仅有 `provider.use`、`tool.use`、`integration.*`、`mcp.use`、`skill.use`、`plugin.use`、`websearch.use`，没有话题动作。托管目录为 `/etc/opencode` 或 `%ProgramData%\opencode` | 【已验证】N7 `config.d.ts` L58–74；N8 `cwn4d15k` L31–36 |
| 配置合并顺序 | 全局配置（`globalSupplementary`）排在项目配置（`projectSupplementary`）之前；合并时后者覆盖前者 | 【已验证】N8 `21r6f54t` L279–287；覆盖语义【推断】 |
| 一次性生成 | `sdk.experimental.generate.text({prompt, model?})`，无 session、无历史、无工具 | 【已验证】N2 `promise/client.d.ts` L26、L42–44；N1 `promise.d.ts` L19；N3 `effect/plugin.d.ts` L37 |
| 历史消息 | `host.messages.list` 可取上文，供分类器判断追问 | 【已验证】R1 L121–124 |

## 3. 方案排序（按可靠性）

判断依据：决定权在代码还是在模型；被绕过后的后果。排名为【推断】，由以上机制推出。

| 排名 | 方案 | 可靠性依据 | 代价 | 主要缺陷 |
|---|---|---|---|---|
| 1 | **网关前置分类门**：在 `sessions.ts` `send()` 调用 prompt 之前，用 `generate.text` 判断消息（附带最近几轮）是否在范围内；范围外直接返回固定拒答 | 决定由代码做出；被拒消息不进入 Agent 上下文，对话内的 prompt 注入无法改写它 | 每条消息多一次模型调用，增加延迟与费用；Host 接口需增加 generate 方法 | 分类器可能误判或被注入。分类提示应只输出判定结果，输入需用分隔符包裹 |
| 2 | **专用 primary agent**：`default_agent` 指向一个 `agents.<id>`，其 `system` 写入范围规则，工具全禁 | 系统提示结构化；工具禁用后越界只会产生文本 | 需改 `isolate()` 的配置；`system` 会替换默认基础提示，需先读 `make29` 的内容 | 仍靠模型遵守，可被对话内注入绕过 |
| 3 | **`context` 钩子插件**：每次请求向 `event.system` 追加范围规则 | 保留默认基础提示；同样覆盖 compaction 与 generate；可按请求动态改写 | 需写插件并通过 `OpenCode.create({plugins})` 注册 | 同方案 2，且插件 API 的稳定性未评估 |
| 4 | **全局 AGENTS.md 追加一段**（`host.ts` L44–53） | 代码量最少，复用现有注入点，每次启动重写 | 全局生效，无法按用户差异化 | 纯提示，同方案 2 |
| 5 | **输出侧审查**：对完整回复再做分类 | 能看到模型实际输出 | 流式 SSE 已把 delta 推给客户端（`sessions.ts` L65–72），事后无法撤回；需缓冲整段回复，破坏流式体验 | 延迟高，实现复杂 |
| — | 仅靠权限或工具规则 | 可硬性禁止动作 | 无法表达话题 | 不能单独作为话题限制，只能作为能力上限（现已存在） |

## 4. 推荐

**第一层（必做）：方案 1，网关前置分类门。** 它是唯一由代码决定的拦截点。拒答文案固定，不经过模型生成。

**第二层（低成本）：方案 4，在 AGENTS.md 追加范围规则。** 让范围内的回答保持在领域内，并处理分类器漏判的情况。改动只有几行，且每次启动由 `isolate()` 重写，无需迁移。

**保留：** `DISABLED_TOOLS` 与 `question`、`skill` 的允许列表（R5、R6）。

**升级路径：** 若需要替换默认基础提示，或要按用户或 Workspace 区分范围，改用方案 2（专用 agent）或方案 3（`context` 插件）。

**大致改动面（未实现）：**
- `src/host.ts`：`Host` 接口（L105–148）增加 generate 方法。CONTEXT.md L11–12 规定网关只通过 Host 使用引擎，因此不应在 `sessions.ts` 直接调用 SDK。`isolate()` 的 AGENTS.md 内容（L44–53）追加范围规则。
- `src/sessions.ts`：`createSessions` 的 deps（L38–44）增加分类器依赖；`send()`（L90–104）在 `owned` 之后、占用 `runningSessions` 之前做门；`SendResult`（L33–36）增加 `refused` 分支。
- `src/app.ts`：L229–242 的 switch 处理 `refused`，返回拒答（HTTP 形式或 SSE 形式待定）。
- `src/server.ts`：L31–43 把分类器接入 `createSessions`。
- 新模块（如 `src/scope.ts`）：集中维护范围描述与分类提示词，写法与 `src/providers.ts` 一致。
- 测试：`src/sessions.test.ts`（已有 `createFakeHost` 模式，L298）新增"被拒消息不调用 `host.sessions.prompt`"；`test/fixtures/fake-model.ts`（L4、L14，当前只记录 url、tools、stream）扩展记录 system，断言范围规则出现在请求中。
- 文档：新增 ADR（如 `docs/adr/0005-scope-gate-in-gateway.md`），并在 CONTEXT.md 补充术语。

**注意事项：**
- **个人 Skill 是绕过风险。** 计划中用户可上传 `SKILL.md`（R9 L9、L26），而 `skill` 工具在允许列表中（R6 L14）。Skill 内容可能指示模型忽略范围。上线前需决定：禁用 `skill` 工具，或只加载全局 Skill。
- **项目配置覆盖全局。** 若将来把 agents 或 permissions 写入 Workspace 的 `opencode.jsonc`，可能覆盖全局规则（N8 `21r6f54t` L279–287）。当前 Workspace 只写 `mcp`（R5 L63–66），应保持这一约束。

## 5. 未知与未验证

1. 【未验证】未运行任何 OpenCode 服务或模型调用。`default_agent` 生效、`agents.<id>.system` 替换默认提示、`context` 钩子对 primary 请求生效，这三点均为代码推断。
2. 【未验证】官方文档不可达，配置字段名仅以 schema 为准。`opencode` 技能（V2 索引）列出的字段名（`default_agent`、`permissions`、`agents`、`instructions`、`plugins`）与 schema 一致。
3. 【未验证】`make29` 默认基础提示的内容未读；替换后是否丢失必要的工具说明，未知。
4. 【未验证】hook 回调抛错的行为，即是否会中止 run。
5. 【未验证】`generate.text` 省略 `model` 时使用哪个模型。网关应显式传入 `MODEL_PROVIDER`、`MODEL_ID`（R4 L41）。
6. 【未验证】分类器的准确率、延迟与成本。需要一次 spike，可参考 `.scratch/tools-visible-spike.ts` 的写法。
7. 【未验证】`.scratch/hello-plugin` 在 2.4.1 是否真的加载；其形态与 N6 一致，但未运行。
8. 【未验证】合并时"后者覆盖前者"的语义未逐行核对。
9. 【未验证】拒答在 playground 中的展示方式未读，影响 HTTP 还是 SSE 的选择。

## 来源

仓库文件（相对于 `C:\Users\daneding\projects\bv-agent\`）：

| ID | 路径 | 使用的行范围 |
|---|---|---|
| R1 | `src/host.ts` | L9–15、L37–63（isolate）、L40–43、L44–53（AGENTS.md）、L54–62（环境变量固定）、L105–148（Host）、L121–124、L165–170 |
| R2 | `src/sessions.ts` | L33–36、L38–44、L65–72、L75、L90–104、L107–112 |
| R3 | `src/app.ts` | L224–242（send 与 switch） |
| R4 | `src/server.ts` | L19–25（createHost）、L31–43、L41（model） |
| R5 | `src/workspace.ts` | L8–36（DISABLED_TOOLS）、L38–44、L59–66 |
| R6 | `test/tool-visibility.e2e.test.ts` | L14、L18、L46–76 |
| R7 | `CONTEXT.md` | L43（个人 Skill） |
| R8 | `docs/adr/0001-in-process-opencode-sdk.md` | L3 |
| R9 | `.scratch/dynamic-mcp-skills/plans/01-personal-mcp-and-skills.md` | L9、L26 |
| R10 | `.scratch/hello-plugin/index.mjs`、`.scratch/hello-plugin-spike.ts` | 插件形态与 `config.plugins` 加载 |
| R11 | `src/sessions.test.ts` | L298（createFakeHost 模式） |
| R12 | `test/fixtures/fake-model.ts` | L4、L14 |

已安装包（`node_modules/.pnpm/` 下）：

| ID | 路径 | 使用的行范围 |
|---|---|---|
| N1 | `@opencode+sdk@2.4.1_@ai-sdk_1ee2e4935a489a60db45c18503f0638d/node_modules/@opencode/sdk/dist/promise.d.ts` | L16、L19、L26；`opencode.d.ts` L6–7 |
| N2 | `@opencode+client@2.4.1_effect@4.1.0/node_modules/@opencode/client/dist/promise/client.d.ts` L26、L42–44；`effect/api/api.d.ts` L181–190（SessionCreateInput） |
| N3 | `@opencode+plugin@2.4.1_@ope_27f0e96b8912e1dffd63592105e3ca0f/node_modules/@opencode/plugin/dist/effect/session.d.ts` L13–19、L26–36、L37–43、L195–213；`effect/plugin.d.ts` L37 |
| N4 | 同上 `dist/effect/permission.d.ts` L19–30；`dist/effect/registration.d.ts` L9–12 |
| N5 | 同上 `dist/promise/registration.d.ts` L8–9 |
| N6 | 同上 `dist/promise/plugin.d.ts` L63–65 |
| N7 | `@opencode+schema@2.4.1/node_modules/@opencode/schema/dist/config.d.ts` L38、L49–57、L58–74、L75、L88–93；`config/agent.d.ts` L24–31 |
| N8 | `@opencode+core@2.4.1_@ai-sd_06f3bfb8e7497e3391632d59cef38384/node_modules/@opencode/core/dist/chunks/`：`model-resolver-k6x035e5.js` L55；`-p6as803f.js` L84–86；`-0ehd4f6q.js` L32–36；`-ntajyxwt.js` L83–110；`-gxpkg6sz.js` L32、L41–50；`-qsqyaba3.js` L112–120、L188–196；`-67427cvw.js` L95–97；`-21r6f54t.js` L279–287；`-cwn4d15k.js` L31–36；`-4v38d7g0.js` L105 |

未能访问的 URL：`https://opencode.ai/docs/agents/`、`https://opencode.ai/docs/permissions/`、`https://opencode.ai/docs/rules/`、`https://opencode.ai/docs/llms.txt`（均 403）；`raw.githubusercontent.com/anomalyco/opencode/dev/packages/web/src/content/docs/{agents,permissions,rules}.mdx`（均 404）。
