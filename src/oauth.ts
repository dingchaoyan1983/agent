import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { McpServer, OAuthConfig, Store } from "./store.ts";
import { decrypt, encrypt } from "./crypto.ts";

const TokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().positive().optional(),
});

type Stored = { access: string; refresh?: string; expiresAt?: number };
type OAuthServer = McpServer & { oauth: OAuthConfig };

export function createOAuth(deps: {
  store: Store;
  key: Buffer;
  redirectUri: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;

  const oauthServer = (name: string): OAuthServer => {
    const server = deps.store.listMcpServers().find((s) => s.name === name);
    if (!server?.oauth) throw new Error(`MCP ${name} 未配置 OAuth`);
    return server as OAuthServer;
  };

  const exchange = async (server: OAuthServer, body: Record<string, string>): Promise<Stored> => {
    const res = await fetchImpl(server.oauth.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: server.oauth.clientId, resource: server.url, ...body }),
    });
    if (!res.ok) throw new Error(`token endpoint responded ${res.status}`);
    const token = TokenResponse.parse(await res.json());
    return {
      access: token.access_token,
      refresh: token.refresh_token,
      expiresAt: token.expires_in ? now() + token.expires_in * 1000 : undefined,
    };
  };

  const save = (userId: string, server: string, cred: Stored) =>
    deps.store.saveCredential(userId, server, encrypt(deps.key, JSON.stringify(cred)));

  return {
    start(userId: string, serverName: string): string {
      const server = oauthServer(serverName);
      const state = randomBytes(16).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      deps.store.saveState({ state, userId, server: serverName, verifier });

      const url = new URL(server.oauth.authorizationUrl);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: server.oauth.clientId,
        redirect_uri: deps.redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: server.url,
        ...(server.oauth.scopes ? { scope: server.oauth.scopes } : {}),
      }).toString();
      return url.toString();
    },

    async complete(state: string, code: string): Promise<{ userId: string; server: string }> {
      const pending = deps.store.takeState(state);
      if (!pending) throw new Error("invalid or expired state");
      const server = oauthServer(pending.server);
      const cred = await exchange(server, {
        grant_type: "authorization_code",
        code,
        redirect_uri: deps.redirectUri,
        code_verifier: pending.verifier,
      });
      save(pending.userId, pending.server, cred);
      return { userId: pending.userId, server: pending.server };
    },

    async accessToken(userId: string, serverName: string): Promise<string | null> {
      const raw = deps.store.getCredential(userId, serverName);
      if (!raw) return null;
      const cred = JSON.parse(decrypt(deps.key, raw)) as Stored;
      if (!cred.expiresAt || cred.expiresAt - now() > 60_000) return cred.access;
      if (!cred.refresh) return null;
      const refreshed = await exchange(oauthServer(serverName), {
        grant_type: "refresh_token",
        refresh_token: cred.refresh,
      });
      save(userId, serverName, { ...refreshed, refresh: refreshed.refresh ?? cred.refresh });
      return refreshed.access;
    },
  };
}
