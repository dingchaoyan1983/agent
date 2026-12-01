import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Command } from "@langchain/langgraph";
import { z } from "zod";
import { createGraph, formSchema, validateAnswer } from "./graph.ts";

const live = process.argv.includes("--live");
const check = process.argv.includes("--check");
if (live) {
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  if (!process.env.DMXAPI_API_KEY) throw new Error("--live 需要 DMXAPI_API_KEY");
}

const graph = await createGraph(live);
const page = await readFile(new URL("./index.html", import.meta.url));
const busy = new Set<string>();
const turnSchema = z.union([
  z.strictObject({ message: z.string().trim().min(1).max(4000) }),
  z.strictObject({ threadId: z.uuid(), formId: z.string().min(1), answer: z.record(z.string(), z.unknown()) }),
]);

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new Error("请求太大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const server = createServer(async (request, response) => {
  const port = (server.address() as AddressInfo).port;
  if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) {
    response.writeHead(403).end();
    return;
  }
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
    return;
  }
  if (request.method !== "POST" || request.url !== "/turn") {
    response.writeHead(404).end();
    return;
  }

  const reject = (status: number, error: string) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error }));
  };
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return reject(415, "需要 JSON 请求");
  const turn = turnSchema.safeParse(await readJson(request).catch(() => undefined));
  if (!turn.success) return reject(400, "请求格式无效");

  const input = turn.data;
  const threadId = "threadId" in input ? input.threadId : randomUUID();
  const config = { configurable: { thread_id: threadId }, recursionLimit: 12 };
  if (busy.has(threadId)) return reject(409, "此会话正在执行");
  busy.add(threadId);
  const emit = (type: string, data: unknown) => response.write(`${JSON.stringify({ type, data })}\n`);

  try {
    let update: Parameters<typeof graph.stream>[0];
    if ("answer" in input) {
      const state = await graph.getState(config);
      const pending = state.tasks.flatMap((task) => task.interrupts).find((item) => item.id === input.formId);
      if (!pending) return reject(409, "找不到待答表单，可能已提交");
      const form = formSchema.parse(pending.value);
      const answer = validateAnswer(form.fields, input.answer);
      if (!answer.success) return reject(400, "请为每道题填写有效答案");
      update = new Command({ resume: answer.data });
    } else {
      update = { messages: [{ role: "user", content: input.message }] };
    }

    response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
    emit("run.started", { threadId, model: live ? "DMX API" : "模拟模型" });
    if ("answer" in input) emit("form.replied", { formId: input.formId, answer: input.answer });

    for await (const event of await graph.stream(update, { ...config, streamMode: "updates" })) {
      for (const message of event.agent?.messages ?? []) {
        if (message.text) emit("assistant.message", { text: message.text });
        for (const call of message.tool_calls ?? []) {
          const skillName = call.name === "load_skill" ? call.args.name : undefined;
          emit("tool.called", { name: call.name, skillName });
        }
      }
    }

    const state = await graph.getState(config);
    const pending = state.tasks.flatMap((task) => task.interrupts);
    if (pending.length) {
      for (const item of pending) emit("form.created", { ...formSchema.parse(item.value), threadId, formId: item.id });
      emit("run.waiting", { threadId });
    } else {
      emit("run.completed", { threadId });
    }
    response.end();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "LangGraph failed");
    if (!response.headersSent) return reject(500, "LangGraph 执行失败，请查看终端");
    emit("run.failed", { message: "LangGraph 执行失败，请查看终端" });
    response.end();
  } finally {
    busy.delete(threadId);
  }
});

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(check ? 0 : Number(process.env.LANGGRAPH_POC_PORT ?? 4420), "127.0.0.1", resolve);
});
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

if (check) {
  try {
    const post = (body: object) => fetch(`${url}/turn`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const events = async (body: object) => {
      const result = await post(body);
      assert.equal(result.status, 200);
      return (await result.text()).trim().split("\n").map((line) => JSON.parse(line));
    };
    const first = await events({ message: "帮我确认技术栈" });
    const pending = first.find((event) => event.type === "form.created")?.data;
    assert.ok(pending?.formId);
    assert.equal(first.at(-1)?.type, "run.waiting");
    const reply = { threadId: pending.threadId, formId: pending.formId };
    const invalid = await post({ ...reply, answer: { stack: "" } });
    assert.equal(invalid.status, 400);
    const answer = { stack: "typescript", features: ["forms", "resume"] };
    const resumed = await events({ ...reply, answer });
    assert.ok(resumed.some((event) => event.type === "assistant.message" && event.data.text.includes("typescript")));
    assert.deepEqual(resumed.at(-1), { type: "run.completed", data: { threadId: pending.threadId } });
    assert.equal((await post({ ...reply, answer })).status, 409);
    const read = await events({ message: "读取项目简介" });
    assert.ok(read.some((event) => event.type === "tool.called" && event.data.name === "read_project_overview"));
    assert.equal(read.at(-1)?.type, "run.completed");
    const skillRun = await events({ message: "请帮我写 OSC API 对接方案" });
    assert.deepEqual(skillRun.filter((event) => event.type === "tool.called").map((event) => event.data), [
      { name: "load_skill", skillName: "draft-integration-plan" },
      { name: "ask_user" },
    ]);
    const skillForm = skillRun.find((event) => event.type === "form.created")?.data;
    assert.ok(skillForm?.formId);
    const skillResume = await events({ threadId: skillForm.threadId, formId: skillForm.formId, answer });
    assert.ok(skillResume.some((event) => event.type === "assistant.message" && event.data.text.includes("准备配置")));
    assert.equal(skillResume.at(-1)?.type, "run.completed");
    console.log("LangGraph PoC: tool loop, Skill loading, Form interrupt, answer validation, and resume passed");
  } finally {
    server.close();
  }
} else {
  console.log(`LangGraph PoC (${live ? "DMX API" : "demo"}): ${url}`);
}
