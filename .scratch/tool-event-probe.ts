import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-probe-"));
await writeFile(join(dir, "a.txt"), "hello world\n");

const toolNames: string[] = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const tools: any[] = body.tools ?? [];
  if (toolNames.length === 0) toolNames.push(...tools.map((t) => t.function?.name ?? t.name));
  const done = (body.messages ?? []).filter((m: any) => m.role === "tool").length;
  const plan = [
    { name: "write", args: { path: join(dir, "b.txt"), content: "created by probe\n" } },
    { name: "edit", args: { path: join(dir, "a.txt"), oldString: "hello", newString: "bye" } },
  ];
  const base = { id: "chatcmpl-probe", object: "chat.completion.chunk", created: 1, model: body.model ?? "fake" };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
  const step = plan[done];
  if (body.tools?.length && step && toolNames.includes(step.name)) {
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "需要先处理文件。" }, finish_reason: null }] });
    send({
      ...base,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: `call_${done}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }],
          },
          finish_reason: null,
        },
      ],
    });
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage });
  } else {
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "完成" }, finish_reason: null }] });
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
  }
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as AddressInfo;

const fakeProviders = {
  ...providers,
  dmxapi: { ...providers.dmxapi, settings: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "fake-key" } },
};
const host = await createHost({ isolatedHome: join(dir, "home"), providers: fakeProviders });
try {
  const session = await host.sessions.create({
    directory: dir,
    title: "probe",
    model: { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" },
  });
  const controller = new AbortController();
  const all: any[] = [];
  const pump = (async () => {
    for await (const event of host.events(controller.signal)) {
      if (!JSON.stringify(event).includes(session.id)) continue;
      all.push(event);
      if (["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"].includes(event.type)) break;
    }
  })();
  await host.sessions.prompt({ sessionId: session.id, text: "请写入 b.txt，然后把 a.txt 里的 hello 改成 bye" });
  await Promise.race([pump, new Promise((r) => setTimeout(r, 120_000))]);
  controller.abort();
  writeFileSync(join(".scratch", "tool-events.jsonl"), all.map((e) => JSON.stringify(e)).join("\n"));
  const history = await host.messages.list({ sessionId: session.id, limit: 50, order: "asc" });
  writeFileSync(join(".scratch", "tool-history.json"), JSON.stringify(history, null, 2));
  console.log("TOOL_NAMES", toolNames);
  console.log("TYPES", [...new Set(all.map((e) => e.type))]);
  console.log("DIR", dir);
} finally {
  await host.close();
  server.close();
}
