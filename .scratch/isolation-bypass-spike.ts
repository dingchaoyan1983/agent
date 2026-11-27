import { mkdtemp, mkdir, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSdk } from "../src/host.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";

const scenario = process.argv[2] ?? "none";
const root = await mkdtemp(join(tmpdir(), `bv-iso-${scenario}-`));
const workspace = join(root, "workspace");
const leak = join(root, "LEAK");
await mkdir(join(workspace, ".agents", "skills"), { recursive: true });
await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));

if (scenario === "xdg-data") process.env.XDG_DATA_HOME = join(leak, "data");
if (scenario === "xdg-all") {
  process.env.XDG_DATA_HOME = join(leak, "data");
  process.env.XDG_CACHE_HOME = join(leak, "cache");
  process.env.XDG_STATE_HOME = join(leak, "state");
}
if (scenario === "config-dir") {
  const cfg = join(leak, "config");
  await mkdir(cfg, { recursive: true });
  await writeFile(
    join(cfg, "opencode.jsonc"),
    JSON.stringify({ mcp: { servers: { "leaked-global-mcp": { type: "remote", url: "http://127.0.0.1:1/mcp" } } } }),
  );
  process.env.OPENCODE_CONFIG_DIR = cfg;
}
await mkdir(leak, { recursive: true });

async function count(dir: string): Promise<number> {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    n += 1;
    if (e.isDirectory()) n += await count(join(dir, e.name));
  }
  return n;
}

const home = join(root, "home");
const sdk = await createSdk({ isolatedHome: home, providers: {}, databasePath: join(root, "sessions.db") });
try {
  await sdk.sessions.create({ location: { directory: workspace }, title: "iso", model: { providerID: "x", id: "y" } });
  const list: any = await sdk.mcp.list({ location: { directory: workspace } });
  console.log(`SCENARIO ${scenario}`);
  console.log(`  MCP_SERVERS_VISIBLE=${JSON.stringify(list.data.map((s: any) => s.name))}`);
} finally {
  await sdk.close();
}
console.log(`  ENTRIES_IN_LEAK_DIR=${await count(leak)} (outside the isolated home; 1 is the config file in config-dir scenario)`);
console.log(`  ENTRIES_IN_ISOLATED_HOME=${await count(home)}`);
console.log(`  LEAK_DIR_TOP=${JSON.stringify(await readdir(leak).catch(() => []))}`);
