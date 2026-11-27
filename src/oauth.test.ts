import { describe, it, expect } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { openStore } from "./store.ts";
import { createOAuth } from "./oauth.ts";

const key = randomBytes(32);

function setup(tokenResponses: Record<string, unknown>[]) {
  const store = openStore(":memory:");
  store.addMcpServer({
    name: "secure",
    url: "http://mcp.local/mcp",
    oauth: { authorizationUrl: "http://auth.local/authorize", tokenUrl: "http://auth.local/token", clientId: "cid" },
  });
  const bodies: URLSearchParams[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    bodies.push(new URLSearchParams(init?.body as string));
    return new Response(JSON.stringify(tokenResponses.shift()), { status: 200 });
  }) as typeof fetch;
  let now = 1_000_000;
  const oauth = createOAuth({
    store,
    key,
    redirectUri: "http://localhost:4400/oauth/callback",
    fetchImpl,
    now: () => now,
  });
  return { store, oauth, bodies, advance: (ms: number) => (now += ms) };
}

describe("createOAuth", () => {
  it("builds an authorization URL with PKCE S256 and resource", () => {
    const { oauth, store } = setup([]);
    const url = new URL(oauth.start("alice", "secure"));
    const state = url.searchParams.get("state")!;
    const pending = store.takeState(state)!;
    const expected = createHash("sha256").update(pending.verifier).digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(expected);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe("http://mcp.local/mcp");
  });

  it("exchanges the code, stores the credential encrypted, and rejects a reused state", async () => {
    const { oauth, store, bodies } = setup([{ access_token: "AT1", refresh_token: "RT1", expires_in: 3600 }]);
    store.saveState({ state: "fixed", userId: "alice", server: "secure", verifier: "v1" });
    await oauth.complete("fixed", "code-1");
    expect(bodies[0].get("grant_type")).toBe("authorization_code");
    expect(bodies[0].get("code_verifier")).toBe("v1");
    expect(store.getCredential("alice", "secure")).not.toContain("AT1");
    await expect(oauth.complete("fixed", "code-1")).rejects.toThrow("invalid or expired state");
  });

  it("returns the stored access token and refreshes it near expiry", async () => {
    const { oauth, store, bodies, advance } = setup([
      { access_token: "AT1", refresh_token: "RT1", expires_in: 3600 },
      { access_token: "AT2", expires_in: 3600 },
    ]);
    store.saveState({ state: "s", userId: "alice", server: "secure", verifier: "v" });
    await oauth.complete("s", "c");
    expect(await oauth.accessToken("alice", "secure")).toBe("AT1");
    advance(3600 * 1000 - 30_000);
    expect(await oauth.accessToken("alice", "secure")).toBe("AT2");
    expect(bodies[1].get("grant_type")).toBe("refresh_token");
    expect(bodies[1].get("refresh_token")).toBe("RT1");
  });

  it("returns null when the user has no credential", async () => {
    const { oauth } = setup([]);
    expect(await oauth.accessToken("bob", "secure")).toBeNull();
  });
});
