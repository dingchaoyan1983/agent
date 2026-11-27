import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { openStore } from "../src/store.ts";
import { createOAuth } from "../src/oauth.ts";
import { createWorkspaces } from "../src/workspace.ts";
import { createSessions } from "../src/sessions.ts";
import { createForms } from "../src/forms.ts";
import { createMcpAccess } from "../src/mcp.ts";
import { createApp } from "../src/app.ts";

const root = await mkdtemp(join(tmpdir(), "bv-http-"));
const skillsDir = join(root, "skills");
await mkdir(skillsDir, { recursive: true });
const host = await createHost({ isolatedHome: join(root, "home"), providers });
const store = openStore(":memory:");
const oauth = createOAuth({ store, key: randomBytes(32), redirectUri: "http://localhost/cb" });
const workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
const forms = createForms({ host });
const mcp = createMcpAccess({ host, store, oauth });
const sessions = createSessions({
  host,
  store,
  mcp,
  forms,
  model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  directoryOf: (userId) => store.getWorkspace(userId),
});
const app = createApp({
  verify: async (token) => (token === "good" ? { userId: "alice" } : null),
  workspaces,
  oauth,
  sessions,
    forms,
});

const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const auth = { cookie: "admin-token=good" };

try {
  await fetch(`${base}/workspace`, { method: "POST", headers: auth });
  const created = (await (await fetch(`${base}/sessions`, { method: "POST", headers: auth })).json()) as { sessionId: string };
  const sessionId = created.sessionId;

  const res = await fetch(`${base}/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ text: "请只回复：你好" }),
  });
  console.log(`HTTP_STATUS=${res.status}`);
  console.log(`CONTENT_TYPE=${res.headers.get("content-type")}`);
  console.log(`CACHE_CONTROL=${res.headers.get("cache-control")}`);

  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  raw += decoder.decode();

  const frames = raw.split("\n\n").filter((f) => f.trim().length > 0);
  const dataFrames = frames.filter((f) => f.startsWith("data: "));
  const events = dataFrames.map((f) => JSON.parse(f.slice("data: ".length)));
  console.log(`FRAMES=${frames.length} DATA_FRAMES=${dataFrames.length}`);
  console.log(`ALL_JSON_OK=${events.length === dataFrames.length}`);
  console.log(`ALL_SAME_SESSION=${events.every((e) => (e.data?.sessionID ?? e.data?.form?.sessionID) === sessionId)}`);
  console.log(`TYPES=${JSON.stringify([...new Set(events.map((e) => e.type))])}`);
  const text = events.filter((e) => e.type === "session.text.delta").map((e) => e.data.delta).join("");
  console.log(`ASSISTANT_TEXT=${text}`);
  console.log(`LAST_TYPE=${events.at(-1)?.type}`);
} finally {
  server.close();
  await host.close();
  store.close();
}
