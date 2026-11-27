import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createOAuth } from "./oauth.ts";
import { createWorkspaces } from "./workspace.ts";
import { createHost } from "./host.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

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

    const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
    try {
      await host.mcp.add({
        server: "oauth-fake",
        location: { directory },
        config: { type: "remote", url: fake.url, headers: { Authorization: `Bearer ${await oauth.accessToken("alice", "oauth-fake")}` } },
      });
      await host.mcp.connect({ server: "oauth-fake", location: { directory } });
      await new Promise((r) => setTimeout(r, 2000));
      expect(fake.seenAuthorization).toContain("Bearer t1");
      const list = JSON.stringify(await host.mcp.list({ location: { directory } }));
      expect(list).toContain("oauth-fake");
    } finally {
      await host.close();
      await fake.close();
      store.close();
    }

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(JSON.stringify(config)).not.toContain("t1");
  }, 60_000);
});
