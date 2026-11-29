import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createOAuth } from "./oauth.ts";
import { buildWorkspaceConfig, createWorkspaces } from "./workspace.ts";
import { createHost, createSdk } from "./host.ts";
import { createMcpAccess } from "./mcp.ts";
import { startFakeMcp, startUnauthorizedMcp } from "../test/fixtures/fake-mcp.ts";

describe("OAuth MCP initialization (fake services)", () => {
  it("authorizes once and makes the MCP visible in the workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-int-"));
    const fake = await startFakeMcp();
    const store = openStore(":memory:");
    store.addMcpServer({
      name: "oauth-fake",
      url: fake.url,
      oauth: { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" },
    });

    const fetchImpl = (async () =>
      new Response(JSON.stringify({ access_token: "t1", expires_in: 3600 }), { status: 200 })) as typeof fetch;
    const oauth = createOAuth({
      store,
      key: randomBytes(32),
      redirectUri: "http://localhost/oauth/callback",
      fetchImpl,
    });
    const workspaces = createWorkspaces({ store, rootDir: join(dir, "users"), skillsDir: join(dir, "skills") });
    await mkdir(join(dir, "skills"), { recursive: true });

    const { directory } = await workspaces.provision("alice");
    const url = new URL(oauth.start("alice", "oauth-fake"));
    await oauth.complete(url.searchParams.get("state")!, "code-1");
    expect(await oauth.accessToken("alice", "oauth-fake")).toBe("t1");

    const sdk = await createSdk({ isolatedHome: join(dir, "home"), providers: {} });
    for (const root of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
      expect(process.env[root]!.startsWith(join(dir, "home"))).toBe(true);
    }
    try {
      await sdk.mcp.add({
        server: "oauth-fake",
        location: { directory },
        config: { type: "remote", url: fake.url, headers: { Authorization: `Bearer ${await oauth.accessToken("alice", "oauth-fake")}` } },
      });
      await sdk.mcp.connect({ server: "oauth-fake", location: { directory } });
      await new Promise((r) => setTimeout(r, 2000));
      expect(fake.seenAuthorization).toContain("Bearer t1");
      const list = JSON.stringify(await sdk.mcp.list({ location: { directory } }));
      expect(list).toContain("oauth-fake");
    } finally {
      await sdk.close();
      await fake.close();
      store.close();
    }

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(JSON.stringify(config)).not.toContain("t1");
  }, 60_000);
});

describe("MCP access against the real SDK", () => {
  it("maps real connection outcomes to ready, auth-required and unavailable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-mcp-"));
    const good = await startFakeMcp();
    const rejecting = await startUnauthorizedMcp();
    const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
    const oauth = { accessToken: async () => "t" };
    const oauthConfig = { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" };

    const prepareFor = async (name: string, url: string) => {
      const store = openStore(":memory:");
      store.addMcpServer({ name, url, oauth: oauthConfig });
      const directory = join(dir, name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
      try {
        return await createMcpAccess({ host, store, oauth, directoryOf: () => directory }).prepare("alice", directory);
      } finally {
        store.close();
      }
    };

    try {
      expect(await prepareFor("good", good.url)).toEqual({ kind: "ready" });
      expect(await prepareFor("rejecting", rejecting.url)).toEqual({ kind: "auth-required", servers: ["rejecting"] });
      expect(await prepareFor("down", "http://127.0.0.1:1/mcp")).toEqual({ kind: "unavailable", servers: ["down"] });
    } finally {
      await host.close();
      await good.close();
      await rejecting.close();
    }
  }, 60_000);
});
