import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";

const mode = process.argv[2] ?? "none";
const isoHome = await mkdtemp(join(tmpdir(), "bv-home-"));
const globalConfigPath = join(homedir(), ".config", "opencode", "opencode.jsonc");

if (mode !== "none") {
  process.env.HOME = isoHome;
  process.env.USERPROFILE = isoHome;
  process.env.XDG_CONFIG_HOME = join(isoHome, ".config");
  process.env.APPDATA = join(isoHome, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(isoHome, "AppData", "Local");
}
if (mode === "home-providers") {
  const globalCfg = JSON.parse(await readFile(globalConfigPath, "utf8"));
  await mkdir(join(isoHome, ".config", "opencode"), { recursive: true });
  await writeFile(
    join(isoHome, ".config", "opencode", "opencode.jsonc"),
    JSON.stringify({ providers: globalCfg.providers }),
  );
}

const { createSdk: createHost } = await import("../src/host.ts");
const dir = await mkdtemp(join(tmpdir(), "bv-iso-"));
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify({ mcp: { servers: {} } }));

const host = await createHost();
try {
  const session = await host.sessions.create({
    location: { directory: dir },
    title: "iso",
    model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  });
  const outcome: { type: string; data?: unknown }[] = [];
  const pump = (async () => {
    for await (const event of host.events.subscribe()) {
      if (event.data?.sessionID !== session.id) continue;
      outcome.push({ type: event.type, data: event.type.endsWith("failed") ? event.data : undefined });
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  })();
  await host.sessions.prompt({ sessionID: session.id, text: "ping" }).catch((err) => console.log(`PROMPT_ERR ${String(err?.message ?? err).slice(0, 200)}`));
  await Promise.race([pump, new Promise((r) => setTimeout(r, 60000))]);
  const last = outcome.at(-1);
  console.log(`MODE=${mode} LAST=${last?.type} SUCCEEDED=${outcome.some((e) => e.type === "session.execution.succeeded")}`);
  if (last?.type === "session.execution.failed") console.log(`MODE=${mode} FAIL_DATA=${JSON.stringify(last.data).slice(0, 300)}`);
  const list = JSON.stringify(await host.mcp.list({ location: { directory: dir } }));
  console.log(`MODE=${mode} MCP_LIST_LEN=${list.length} HAS_JENKINS=${list.includes("jenkins")}`);
} finally {
  await host.close();
}
