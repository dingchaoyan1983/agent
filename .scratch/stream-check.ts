import { createServer } from "node:http";
import { mkdtemp, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { openStore } from "../src/store.ts";
import { createOAuth } from "../src/oauth.ts";
import { createWorkspaces, DISABLED_TOOLS } from "../src/workspace.ts";
import { createSessions } from "../src/sessions.ts";
import { createForms } from "../src/forms.ts";
import { createMcpAccess } from "../src/mcp.ts";
import { createApp } from "../src/app.ts";
import { randomBytes } from "node:crypto";

const CHUNKS = ["一", "二", "三", "四", "五"];
const GAP_MS = 400;

const fake = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model ?? "fake" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const send = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
  if (!body.tools?.length) {
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "标题" }, finish_reason: null }] });
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    res.end("data: [DONE]\n\n");
    return;
  }
  for (const piece of CHUNKS) {
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: piece }, finish_reason: null }] });
    await new Promise((r) => setTimeout(r, GAP_MS));
  }
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
const fakePort = (fake.address() as AddressInfo).port;

const root = await mkdtemp(join(tmpdir(), "bv-stream-"));
const skillsDir = join(root, "skills");
await mkdir(skillsDir, { recursive: true });
const fakeProviders = {
  ...providers,
  dmxapi: { ...providers.dmxapi, settings: { baseURL: `http://127.0.0.1:${fakePort}/v1`, apiKey: "fake-key" } },
};
const model = { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" };
const host = await createHost({ isolatedHome: join(root, "home"), providers: fakeProviders, tools: DISABLED_TOOLS });
const store = openStore(":memory:");
const oauth = createOAuth({ store, key: randomBytes(32), redirectUri: "http://localhost/cb" });
const workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
const forms = createForms({ host });
const mcp = createMcpAccess({ host, store, oauth });
const sessions = createSessions({
  host,
  mcp,
  forms,
  model,
  directoryOf: (userId) => {
    const directory = workspaces.directoryFor(userId);
    return existsSync(directory) ? directory : undefined;
  },
});
const app = createApp({
  verify: async (token) => (token.startsWith("good-") ? { userId: token.slice("good-".length) } : null),
  workspaces,
  oauth,
  sessions,
  forms,
});
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const headers = { cookie: "admin-token=good-alice", "content-type": "application/json" };

try {
  await fetch(`${base}/workspace`, { method: "POST", headers });
  const { sessionId } = (await (await fetch(`${base}/sessions`, { method: "POST", headers })).json()) as { sessionId: string };
  const started = Date.now();
  const res = await fetch(`${base}/sessions/${sessionId}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ text: "hi" }),
  });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const arrivals: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (!frame.startsWith("data: ")) continue;
      const event = JSON.parse(frame.slice("data: ".length));
      if (event.type === "session.text.delta") arrivals.push(`${Date.now() - started}ms delta=${event.data.delta}`);
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  }
  console.log("TEXT_DELTA_ARRIVALS");
  console.log(arrivals.join("\n"));
} finally {
  server.close();
  await host.close();
  store.close();
  fake.close();
}
