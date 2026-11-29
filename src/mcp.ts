import type { Host } from "./host.ts";
import type { Store } from "./store.ts";
import type { createOAuth } from "./oauth.ts";

export type McpResult =
  | { kind: "ready" }
  | { kind: "auth-required"; servers: string[] }
  | { kind: "unavailable"; servers: string[] };

export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  status: string;
};

export function createMcpAccess(deps: {
  host: Pick<Host, "mcp">;
  store: Pick<Store, "listMcpServers" | "getCredential">;
  oauth: Pick<ReturnType<typeof createOAuth>, "accessToken">;
  directoryOf: (userId: string) => string | undefined;
}) {
  return {
    async prepare(userId: string, directory: string): Promise<McpResult> {
      const servers = deps.store.listMcpServers().filter((s) => s.oauth);

      const candidates: { name: string; url: string; token: string }[] = [];
      const missing: string[] = [];
      for (const s of servers) {
        const token = await deps.oauth.accessToken(userId, s.name);
        if (token) candidates.push({ name: s.name, url: s.url, token });
        else missing.push(s.name);
      }
      if (missing.length > 0) return { kind: "auth-required", servers: missing };

      const needsAuth: string[] = [];
      const unavailable: string[] = [];
      for (const c of candidates) {
        const outcome = await deps.host.mcp.connect({ directory, server: c.name, url: c.url, token: c.token });
        if (outcome === "needs-auth") needsAuth.push(c.name);
        else if (outcome === "unavailable") unavailable.push(c.name);
      }
      if (needsAuth.length > 0) return { kind: "auth-required", servers: needsAuth };
      if (unavailable.length > 0) return { kind: "unavailable", servers: unavailable };
      return { kind: "ready" };
    },

    async list(userId: string): Promise<McpStatus[]> {
      const servers = deps.store.listMcpServers();
      if (servers.length === 0) return [];
      const directory = deps.directoryOf(userId);
      let runtime: { name: string; status: string }[] = [];
      if (directory) {
        runtime = await deps.host.mcp.list(directory).catch(() => []);
      }
      const byName = new Map(runtime.map((entry) => [entry.name, entry.status]));
      return servers.map((server) => ({
        name: server.name,
        url: server.url,
        oauth: Boolean(server.oauth),
        authorized: server.oauth ? Boolean(deps.store.getCredential(userId, server.name)) : true,
        status: byName.get(server.name) ?? "idle",
      }));
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
