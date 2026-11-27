import { mkdtemp, mkdir, writeFile, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { createSdk } from "../src/host.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

const startedAt = Date.now();
const token = "SENTINEL-" + randomBytes(12).toString("hex");
const needles: [string, Buffer][] = [
  ["utf8", Buffer.from(token, "utf8")],
  ["utf16le", Buffer.from(token, "utf16le")],
  ["base64(token)", Buffer.from(Buffer.from(token).toString("base64"))],
];

const root = await mkdtemp(join(tmpdir(), "bv-token-"));
const workspace = join(root, "workspace");
await mkdir(join(workspace, ".agents", "skills"), { recursive: true });
await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
const options = { databasePath: join(root, "sessions.db"), isolatedHome: join(root, "home"), providers: {} };

const fake = await startFakeMcp();
const logs: string[] = [];
const events: string[] = [];

async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile()) yield p;
  }
}

const scan = async (label: string, dir: string, onlyNewerThan?: number) => {
  let files = 0;
  const hits: string[] = [];
  for await (const p of walk(dir)) {
    const s = await stat(p).catch(() => null);
    if (!s || (onlyNewerThan && s.mtimeMs < onlyNewerThan) || s.size > 300_000_000) continue;
    files += 1;
    const buf = await readFile(p).catch(() => null);
    if (!buf) continue;
    for (const [kind, needle] of needles) if (buf.includes(needle)) hits.push(`${p} (${s.size} bytes, ${kind})`);
  }
  console.log(`SCAN ${label}: files=${files} hits=${hits.length}`);
  for (const h of hits) console.log(`  HIT ${h}`);
  return hits.length;
};

const location = { directory: workspace };
let sdk = await createSdk({ ...options, onLog: (e) => logs.push(`${e.message} ${JSON.stringify(e.attributes ?? "")}`) });
const pump = (async () => {
  for await (const event of sdk.events.subscribe()) events.push(JSON.stringify(event));
})().catch(() => {});

let total = 0;
const control = "CONTROL-" + randomBytes(8).toString("hex");
let controlCreated = "not attempted";
try {
  await sdk.sessions.create({ location, title: control, model: { providerID: "x", id: "y" } as any });
  controlCreated = "created";
} catch (err: any) {
  controlCreated = "FAILED " + String(err?.message ?? err).slice(0, 160);
}
console.log("CONTROL_SESSION=" + controlCreated);
try {
  await sdk.mcp.add({
    server: "oauth-fake",
    location,
    config: { type: "remote", url: fake.url, headers: { Authorization: `Bearer ${token}` } },
  });
  await sdk.mcp.connect({ server: "oauth-fake", location });
  const list = JSON.stringify(await sdk.mcp.list({ location }));
  await new Promise((r) => setTimeout(r, 1500));
  console.log(`TOKEN_REACHED_SERVER=${fake.seenAuthorization.some((h) => h.includes(token))}`);
  console.log(`LIST_RESPONSE_CONTAINS_TOKEN=${list.includes(token)}`);
  console.log(`EVENTS_CAPTURED=${events.length} EVENTS_CONTAIN_TOKEN=${events.some((e) => e.includes(token))}`);
  console.log(`LOGS_CAPTURED=${logs.length} LOGS_CONTAIN_TOKEN=${logs.some((l) => l.includes(token))}`);
  total += await scan("while running (isolated root)", root);
} finally {
  await sdk.close();
}

total += await scan("after close (isolated root)", root);
{
  let controlHits = 0;
  const files: string[] = [];
  for await (const p of walk(root)) {
    const st = await stat(p);
    files.push(p.replace(root, "<root>") + " " + st.size);
    if ((await readFile(p)).includes(Buffer.from(control))) controlHits += 1;
  }
  console.log("ROOT_FILES=" + files.join(" | "));
  console.log("CONTROL_FOUND_IN_FILES=" + controlHits);
}

sdk = await createSdk(options);
try {
  const list: any = await sdk.mcp.list({ location });
  const entry = list.data.find((s: any) => s.name === "oauth-fake");
  console.log(`AFTER_RESTART_ENTRY_PRESENT=${Boolean(entry)} status=${JSON.stringify(entry?.status ?? null)}`);
  console.log(`AFTER_RESTART_LIST_CONTAINS_TOKEN=${JSON.stringify(list).includes(token)}`);
} finally {
  await sdk.close();
}
await pump;
await fake.close();

const real = [
  join(homedir(), ".local", "share", "opencode"),
  join(homedir(), ".config", "opencode"),
  join(homedir(), ".opencode"),
  join(process.env.APPDATA ?? "", "opencode"),
  join(process.env.LOCALAPPDATA ?? "", "opencode"),
];
console.log(`NOTE process homedir() now = ${homedir()}`);
for (const d of ["C:\\Users\\daneding\\.local\\share\\opencode", "C:\\Users\\daneding\\.config\\opencode", "C:\\Users\\daneding\\.opencode", "C:\\Users\\daneding\\AppData\\Roaming\\opencode", "C:\\Users\\daneding\\AppData\\Local\\opencode", ...real]) {
  total += await scan(`real user dir ${d} (modified since start)`, d, startedAt);
}
total += await scan("os tmpdir (modified since start)", tmpdir(), startedAt);
console.log(`TOTAL_HITS=${total}`);
console.log(`ROOT=${root}`);
