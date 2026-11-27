import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createSdk } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig, DISABLED_TOOLS } from "../src/workspace.ts";

const requests: { url: string; tools: string[]; stream: boolean; keys: string[] }[] = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  requests.push({
    url: req.url ?? "",
    tools: (body.tools ?? []).map((t: any) => t.function?.name ?? t.name ?? "?"),
    stream: Boolean(body.stream),
    keys: Object.keys(body),
  });
  const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: body.model ?? "m" };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] });
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    res.end("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;

const fakeProviders = JSON.parse(JSON.stringify(providers));
fakeProviders.dmxapi.settings = { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "fake-key" };

const root = await mkdtemp(join(tmpdir(), "bv-visible-"));
const sdk = await createSdk({ isolatedHome: join(root, "home"), providers: fakeProviders, databasePath: join(root, "s.db") });

const probe = async (label: string, config: unknown) => {
  const dir = join(root, label);
  await mkdir(join(dir, ".agents", "skills", "probe-skill"), { recursive: true });
  await writeFile(join(dir, ".agents", "skills", "probe-skill", "SKILL.md"), "---\nname: probe-skill\ndescription: probe\n---\nprobe\n");
  await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(config));
  const session = await sdk.sessions.create({ location: { directory: dir }, title: label, model: { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" } });
  const before = requests.length;
  const done = (async () => {
    for await (const raw of sdk.events.subscribe()) {
      const e = raw as unknown as { type: string; data?: { sessionID?: string } };
      if (e.data?.sessionID !== session.id) continue;
      if (e.type.startsWith("session.execution.") && e.type !== "session.execution.started") return e.type;
    }
  })();
  await sdk.sessions.prompt({ sessionID: session.id, text: "hi" });
  const outcome = await Promise.race([done, new Promise((r) => setTimeout(() => r("TIMEOUT"), 60000))]);
  const mine = requests.slice(before);
  console.log(`PROBE ${label}: outcome=${outcome} requests=${mine.length} url=${mine[0]?.url} stream=${mine[0]?.stream}`);
  console.log(`PROBE ${label}: tools(${mine[0]?.tools.length}) = ${JSON.stringify(mine[0]?.tools)}`);
  return mine[0]?.tools ?? [];
};

try {
  const production = await probe("production", buildWorkspaceConfig([]));
  const baseline = await probe("baseline", { mcp: { servers: {} } });
  const disabled = new Set(DISABLED_TOOLS);
  console.log(`UNIVERSE(baseline)=${baseline.length} VISIBLE(production)=${production.length}`);
  console.log(`BASELINE_NOT_IN_DISABLED_NOR_VISIBLE=${JSON.stringify(baseline.filter((t) => !disabled.has(t) && !production.includes(t)))}`);
  console.log(`DISABLED_BUT_NOT_IN_BASELINE=${JSON.stringify([...disabled].filter((t) => !baseline.includes(t)))}`);
  console.log(`VISIBLE_BUT_NOT_IN_BASELINE=${JSON.stringify(production.filter((t) => !baseline.includes(t)))}`);
  console.log(`VISIBLE_AND_DISABLED=${JSON.stringify(production.filter((t) => disabled.has(t)))}`);
} finally {
  await sdk.close();
  server.close();
}
