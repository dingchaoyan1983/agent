import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";

export type McpResult =
  | { kind: "ready" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "unavailable"; servers: string[] };

// The SDK's Host type resolves to `any` under our tsconfig, so its status type gives no checking; pin the shape we rely on here.
type McpStatus = { status: "connected" | "needs_auth" | "failed" | "pending" | "disabled" };

export function createMcpAccess(deps: {
  host: Host;
  store: Pick<Store, "listMcpServers">;
  oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
}) {
  return {
    async prepare(userId: string, directory: string): Promise<McpResult> {
      const location = { directory };
      const servers = deps.store.listMcpServers().filter((s) => s.oauth);

      const tokens = new Map<string, string>();
      const missing: string[] = [];
      for (const s of servers) {
        const token = await deps.oauth.accessToken(userId, s.name);
        if (token) tokens.set(s.name, token);
        else missing.push(s.name);
      }
      if (missing.length > 0) return { kind: "auth-required", servers: missing };

      const needsAuth: string[] = [];
      const unavailable: string[] = [];
      for (const s of servers) {
        try {
          await deps.host.mcp.add({
            server: s.name,
            location,
            config: { type: "remote", url: s.url, headers: { Authorization: `Bearer ${tokens.get(s.name)}` } },
          });
          await deps.host.mcp.connect({ server: s.name, location });
          const { data } = await deps.host.mcp.list({ location });
          const status: McpStatus | undefined = data.find((entry: { name: string }) => entry.name === s.name)?.status;
          if (status?.status === "connected") continue;
          console.error(`mcp ${s.name} is not connected:`, status);
          (status?.status === "needs_auth" ? needsAuth : unavailable).push(s.name);
        } catch (err) {
          console.error(`mcp ${s.name} failed to connect:`, err);
          unavailable.push(s.name);
        }
      }
      if (needsAuth.length > 0) return { kind: "auth-required", servers: needsAuth };
      if (unavailable.length > 0) return { kind: "unavailable", servers: unavailable };
      return { kind: "ready" };
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
