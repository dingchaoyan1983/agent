# LangGraph Agent 原型

这个原型用 LangGraph 从零搭建模型与工具的循环，验证 Agent 是否能发出结构化 Questions、等用户回答，并继续执行同一会话。它在独立端口运行，方便与现有 OpenCode SDK 版并排体验。

```bash
pnpm install
pnpm --filter bv-agent-langgraph-poc dev
```

打开 <http://127.0.0.1:4420>。直接点击「开始新会话」，Agent 会用 `load_skill` 加载示例对接方案 Skill，再显示 Questions。填写技术栈和关注点后，点击「提交答案并继续」。页面底部能看到 Skill 名称、工具调用和表单事件。输入「读取项目简介」则会走一个不暂停的只读工具调用。

默认用模拟模型，工具调用、暂停与恢复都走真实 LangGraph。要改用仓库已有 `.env` 或环境变量中的 `DMXAPI_API_KEY`，运行：

```bash
pnpm --filter bv-agent-langgraph-poc dev --live
```

可以用 `MODEL_ID` 选择模型，用 `LANGGRAPH_POC_PORT` 改端口。自动检查：`pnpm --filter bv-agent-langgraph-poc check`。

## 添加 Skill

把 `SKILL.md` 放到仓库根目录的 `skills/<name>/`，写明 YAML frontmatter 中的 `name`（与目录同名）和 `description`，后面写步骤正文。重启后，原型会发现该 Skill；项目 Skill 和原型自带 Skill 同名时，项目 Skill 优先。模型先看到名称和描述，只有调用 `load_skill` 才会收到正文。

模拟模式只演示自带的 `draft-integration-plan`。验证模型能否根据描述主动选择自定义 Skill，请用 `--live`。

## 与 OpenCode SDK 版对照

| 环节 | OpenCode SDK 版 | LangGraph 原型 |
| --- | --- | --- |
| 工具执行 | SDK 执行自带的 Agent 循环 | `graph.ts` 显式定义模型节点、工具节点和循环 |
| Skill | SDK 从 Workspace 查找 Skill | 启动时建立目录，模型通过 `load_skill` 获取正文 |
| 提问 | SDK 产生 Form 事件 | `ask_user` 调用 `interrupt`，`server.ts` 把待答结果转成 `form.created` |
| 继续 | 调用 SDK 的表单回复接口 | 用同一个 `thread_id` 执行 `Command({ resume: answer })` |
| 前端 | 现有 Playground 消费 SSE | 原型页面消费 NDJSON，渲染表单并展示状态和原始事件 |

原型仅监听本机，使用内存 checkpoint。重启会丢失会话，页面刷新不会自动找回表单；这版只验证一次一个表单和请求中的消息级流式输出。
