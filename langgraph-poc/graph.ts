import { readFile } from "node:fs/promises";
import { AIMessage, SystemMessage, isAIMessage, isToolMessage, type BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { END, MemorySaver, MessagesAnnotation, START, StateGraph, interrupt } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import { providers } from "../src/providers.ts";
import { discoverSkills } from "./skills.ts";

const option = z.object({ value: z.string().min(1), label: z.string().min(1) });
export const formSchema = z.object({
  title: z.string().min(1),
  fields: z.array(z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1),
    type: z.enum(["string", "multiselect"]),
    options: z.array(option).min(1),
    custom: z.boolean(),
  })).min(1).max(5),
}).refine(({ fields }) => new Set(fields.map((field) => field.key)).size === fields.length, "字段名必须唯一");

const askUser = tool((input) => interrupt(input), {
  name: "ask_user",
  description: "暂停并显示表单，收集用户的单选、多选或自定义文本答案。每次调用仅生成一张表单。",
  schema: formSchema,
});

const readOverview = tool(() => readFile(new URL("../CONTEXT.md", import.meta.url), "utf8"), {
  name: "read_project_overview",
  description: "读取 bv-agent 的项目术语与架构简介（只读）。",
  schema: z.object({}),
});

function demoModel(messages: BaseMessage[]) {
  const last = messages.at(-1);
  const loadedSkill = messages.some((message) =>
    isToolMessage(message) && message.name === "load_skill" && !message.text.startsWith("未找到 Skill："));
  if (last && isToolMessage(last) && last.name === "load_skill" && !loadedSkill) {
    return new AIMessage(last.text);
  }
  if (last && isToolMessage(last) && last.name === "ask_user") {
    const plan = loadedSkill ? "\n\n对接方案：1. 准备配置；2. 验证一条链路；3. 记录验证结果。" : "";
    return new AIMessage(`已继续执行。你提交的答案：${last.content}${plan}`);
  }
  if (last && isToolMessage(last) && last.name === "read_project_overview") {
    return new AIMessage("已读取项目简介。bv-agent 为每个用户提供 Workspace，并负责 Agent 会话与 MCP 接入。");
  }
  if (!loadedSkill && typeof last?.content === "string" && last.content.includes("对接方案")) {
    return new AIMessage({
      content: "我先加载对接方案 Skill。",
      tool_calls: [{ id: "demo_skill", name: "load_skill", args: { name: "draft-integration-plan" } }],
    });
  }
  if (typeof last?.content === "string" && last.content.includes("项目简介")) {
    return new AIMessage({
      content: "我先读取项目简介。",
      tool_calls: [{ id: "demo_read", name: "read_project_overview", args: {} }],
    });
  }
  return new AIMessage({
    content: loadedSkill ? "按 Skill 的说明，我先确认技术栈和你想验证的能力。" : "我先确认技术栈和你想验证的能力。",
    tool_calls: [{
      id: "demo_questions",
      name: "ask_user",
      args: {
        title: "Questions",
        fields: [
          { key: "stack", label: "技术栈", type: "string", custom: true,
            options: [{ value: "typescript", label: "TypeScript" }, { value: "python", label: "Python" }] },
          { key: "features", label: "希望验证哪些能力？", type: "multiselect", custom: false,
            options: [{ value: "forms", label: "结构化表单" }, { value: "resume", label: "暂停与恢复" }] },
        ],
      },
    }],
  });
}

export async function createGraph(live: boolean) {
  const skills = await discoverSkills();
  const loadSkill = tool(({ name }) => skills.get(name)?.body ?? `未找到 Skill：${name}`, {
    name: "load_skill",
    description: "根据 Skill 目录中的准确名称，加载该 Skill 的完整说明。参数是名称，不是文件路径。",
    schema: z.object({ name: z.string().min(1) }),
  });
  const tools = [askUser, readOverview, loadSkill];
  const catalog = Array.from(skills, ([name, { description }]) => ({ name, description }));
  const system = new SystemMessage([
    "你是 bv-agent 的编程助手原型。需要用户选择时调用 ask_user；涉及本项目时可先调用 read_project_overview。每一步只调用一个工具，用中文回答。",
    "以下是可用 Skill 的目录；遇到匹配的任务先调用 load_skill 获取正文，再按说明执行。",
    JSON.stringify(catalog),
  ].join("\n"));
  const model = live ? new ChatOpenAI({
    model: process.env.MODEL_ID ?? Object.keys(providers.dmxapi.models)[0],
    apiKey: process.env.DMXAPI_API_KEY,
    configuration: { baseURL: providers.dmxapi.settings.baseURL },
  }).bindTools(tools, { parallel_tool_calls: false }) : undefined;

  return new StateGraph(MessagesAnnotation)
    .addNode("agent", async ({ messages }) => {
      const reply = model ? await model.invoke([system, ...messages]) : demoModel(messages);
      // shortcut: the browser displays one pending Form; add parallel interrupt handling if the PoC needs it.
      if ((reply.tool_calls?.length ?? 0) > 1) throw new Error("原型一次只处理一个工具调用");
      return { messages: [reply] };
    })
    .addNode("tools", new ToolNode(tools, { handleToolErrors: false }))
    .addEdge(START, "agent")
    .addConditionalEdges("agent", ({ messages }) => {
      const last = messages.at(-1);
      return last && isAIMessage(last) && last.tool_calls?.length ? "tools" : END;
    }, ["tools", END])
    .addEdge("tools", "agent")
    .compile({ checkpointer: new MemorySaver() });
}

export function validateAnswer(fields: z.infer<typeof formSchema>["fields"], input: unknown) {
  return z.strictObject(Object.fromEntries(fields.map((field) => {
    const values = field.options.map((entry) => entry.value);
    const value = field.custom ? z.string().trim().min(1).max(500) : z.enum(values);
    return [field.key, field.type === "multiselect" ? z.array(value).min(1).max(values.length + Number(field.custom)) : value];
  }))).safeParse(input);
}
