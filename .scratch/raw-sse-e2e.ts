import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { openStore } from "../src/store.ts";
import { createOAuth } from "../src/oauth.ts";
import { createSessions } from "../src/sessions.ts";
import { createForms } from "../src/forms.ts";
import { createMcpAccess } from "../src/mcp.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-raw-"));
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
await mkdir(join(dir, ".agents", "skills"), { recursive: true });

const host = await createHost({ isolatedHome: join(dir, "home"), providers });
const store = openStore(":memory:");
const oauth = createOAuth({ store, key: randomBytes(32), redirectUri: "http://localhost/cb" });
const forms = createForms({ host });
const mcp = createMcpAccess({ host, store, oauth });
const sessions = createSessions({
  host,
  store,
  mcp,
  forms,
  model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  directoryOf: () => dir,
});

const sse = async (...args: Parameters<typeof sessions.send>) => {
  const result = await sessions.send(...args);
  if (result.kind !== "started") throw new Error(result.kind);
  return result.sse;
};

const observed: string[] = [];
const globalWatch = (async () => {
  for await (const event of host.events.subscribe()) {
    if (JSON.stringify(event).includes(currentSession)) observed.push(event.type);
  }
})().catch(() => {});
let currentSession = "";

const readAll = async (body: NodeJS.ReadableStream, onChunk?: (s: string) => void) => {
  let out = "";
  for await (const chunk of body) {
    out += chunk;
    onChunk?.(String(chunk));
  }
  return out;
};

try {
  currentSession = await sessions.create("alice");
  const id = currentSession;

  const c2 = new AbortController();
  const sse2 = await sse("alice", id, "请写一段很长的文章，至少两千字。", c2.signal);
  let seen = 0;
  await readAll(sse2.body, () => {
    seen += 1;
    if (seen === 5) c2.abort();
  });
  console.log(`RUN2_EVENTS_BEFORE_ABORT=${seen}`);
  await new Promise((r) => setTimeout(r, 15000));
  console.log(`RUN2_OPENCODE_TYPES_AFTER=${JSON.stringify([...new Set(observed.slice(-8))])}`);
  console.log(`RUN2_INTERRUPTED_IN_OPENCODE=${observed.includes("session.execution.interrupted")}`);
  console.log(`RUN2_SUCCEEDED_IN_OPENCODE=${observed.includes("session.execution.succeeded")}`);
} finally {
  await host.close();
  store.close();
}
