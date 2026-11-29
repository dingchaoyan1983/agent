import { mkdtemp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { createHost } from "../../src/host.ts";
import { providers } from "../../src/providers.ts";
import { openStore } from "../../src/store.ts";
import { createOAuth } from "../../src/oauth.ts";
import { createWorkspaces, DISABLED_TOOLS } from "../../src/workspace.ts";
import { createSessions } from "../../src/sessions.ts";
import { createForms } from "../../src/forms.ts";
import { createMcpAccess } from "../../src/mcp.ts";
import { createApp } from "../../src/app.ts";

export type Parsed = { type: string; data?: any };

export const model = { providerID: "dmxapi", id: "deepseek-v4.1-flash-1017" };

export const auth = (token: string) => ({ cookie: `admin-token=${token}` });

export const textOf = (events: Parsed[]) =>
  events
    .filter((e) => e.type === "session.text.delta")
    .map((e) => e.data.delta)
    .join("");

export async function readEvents(
  res: Response,
  stop: (events: Parsed[]) => boolean,
  controller: AbortController,
  timeoutMs: number,
): Promise<Parsed[]> {
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Parsed[] = [];
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (frame.startsWith("data: ")) events.push(JSON.parse(frame.slice("data: ".length)));
        if (stop(events)) return events;
      }
    }
    return events;
  } catch (err) {
    if (controller.signal.aborted) return events;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function startE2eApp() {
  const root = await mkdtemp(join(tmpdir(), "bv-e2e-"));
  const skillsDir = join(root, "skills");
  await mkdir(skillsDir, { recursive: true });
  const host = await createHost({ isolatedHome: join(root, "home"), providers, tools: DISABLED_TOOLS });
  const store = openStore(":memory:");
  const oauth = createOAuth({ store, key: randomBytes(32), redirectUri: "http://localhost/cb" });
  const workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
  const forms = createForms({ host });
  const mcp = createMcpAccess({
    host,
    store,
    oauth,
    directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
  });
  const sessions = createSessions({
    host,
    mcp,
    forms,
    model,
    directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
  });
  const app = createApp({
    verify: async (token) => (token.startsWith("good-") ? { userId: token.slice("good-".length) } : null),
    workspaces,
    oauth,
    mcp,
    sessions,
    forms,
    limits: { maxBytes: 5 * 1024 * 1024, maxCount: 4 },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  const post = (path: string, name: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { ...auth(`good-${name}`), "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return {
    base,
    post,
    async provisionSession(name: string) {
      const token = `good-${name}`;
      await fetch(`${base}/workspace`, { method: "POST", headers: auth(token) });
      const { sessionId } = (await (await fetch(`${base}/sessions`, { method: "POST", headers: auth(token) })).json()) as {
        sessionId: string;
      };
      return sessionId;
    },
    startMessage: (name: string, sessionId: string, text: string, signal: AbortSignal) =>
      fetch(`${base}/sessions/${sessionId}/messages`, {
        method: "POST",
        headers: { ...auth(`good-${name}`), "content-type": "application/json" },
        body: JSON.stringify({ text }),
        signal,
      }),
    async close() {
      server.close();
      await host.close();
      store.close();
    },
  };
}
