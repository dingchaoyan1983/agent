import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost, type Host } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { openStore, type Store } from "../src/store.ts";
import { createWorkspaces, DISABLED_TOOLS } from "../src/workspace.ts";
import { model } from "./helpers/e2e-app.ts";
import { startFakeModel } from "./fixtures/fake-model.ts";

// The tools the model may see in a provisioned Workspace with no MCP servers. Update this list deliberately when
// enabling or disabling a tool in src/workspace.ts; a tool OpenCode adds on its own must make this test fail.
const ALLOWED_TOOLS = ["question", "skill"];

const TERMINAL = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"];

describe.skipIf(process.env.E2E !== "1")("tools visible to the model", () => {
  let fakeModel: Awaited<ReturnType<typeof startFakeModel>>;
  let host: Host;
  let store: Store;
  let workspaces: ReturnType<typeof createWorkspaces>;

  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "bv-visible-"));
    const skillsDir = join(root, "skills");
    await mkdir(join(skillsDir, "probe-skill"), { recursive: true });
    await writeFile(join(skillsDir, "probe-skill", "SKILL.md"), "---\nname: probe-skill\ndescription: probe\n---\nprobe\n");

    fakeModel = await startFakeModel();
    const fakeProviders = {
      ...providers,
      dmxapi: { ...providers.dmxapi, settings: { baseURL: fakeModel.baseURL, apiKey: "fake-key" } },
    };
    host = await createHost({ isolatedHome: join(root, "home"), providers: fakeProviders, tools: DISABLED_TOOLS });
    store = openStore(":memory:");
    workspaces = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
  }, 60_000);

  afterAll(async () => {
    await host?.close();
    await fakeModel?.close();
    store?.close();
  });

  it("exposes exactly the allowed tools to the model in a provisioned Workspace", async () => {
    const { directory } = await workspaces.provision("gate");
    const session = await host.sessions.create({ directory, title: "gate", model });

    const controller = new AbortController();
    const finished = (async () => {
      for await (const event of host.events(controller.signal)) {
        if (event.data?.sessionID === session.id && TERMINAL.includes(event.type)) return event.type;
      }
      return "ENDED";
    })();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("TIMEOUT"), 90_000);
    });
    let outcome: string;
    try {
      await host.sessions.prompt({ sessionId: session.id, text: "hi" });
      outcome = await Promise.race([finished, timeout]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }

    expect(outcome).toBe("session.execution.succeeded");
    const withTools = fakeModel.requests.filter((r) => r.tools.length > 0);
    expect(withTools.length, `no request to the model carried a tools list: ${JSON.stringify(fakeModel.requests)}`).toBeGreaterThan(0);
    for (const request of withTools) {
      expect([...request.tools].sort()).toEqual([...ALLOWED_TOOLS].sort());
    }
  }, 120_000);
});
