import type { Host, McpConfig } from "./host.ts";
import type { Store, McpServer } from "./store.ts";

export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  status: string;
};

export type McpAuth = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export function createMcpAccess(deps: {
  host: Pick<Host, "mcp" | "integration">;
  store: Pick<Store, "listMcpServers">;
  directoryOf: (userId: string) => string | undefined;
}) {
  const serverFor = (name: string) => deps.store.listMcpServers().find((entry) => entry.name === name);

  const ensureAdded = async (directory: string, server: { name: string; config: McpConfig }) => {
    await deps.host.mcp.add({
      directory,
      server: server.name,
      config: server.config as McpConfig,
    });
  };

  const integrationFor = async (directory: string, name: string) => {
    const integrations = await deps.host.integration.list(directory);
    return integrations.find((entry) => entry.metadata?.source === "mcp" && entry.name === name);
  };

  return {
    async prepare(_userId: string, directory: string): Promise<void> {
      for (const server of deps.store.listMcpServers()) {
        try {
          await ensureAdded(directory, server);
          await deps.host.mcp.connect({
            directory,
            server: server.name,
          });
        } catch (err) {
          console.error(`mcp ${server.name} prepare failed:`, err);
        }
      }
    },

    async list(userId: string): Promise<McpStatus[]> {
      const servers = deps.store.listMcpServers();
      if (servers.length === 0) return [];
      const directory = deps.directoryOf(userId);
      const oauthOf = (server: McpServer) => server.config.oauth !== false;
      if (!directory)
        return servers.map((server) => ({
          name: server.name,
          url: server.config.url,
          oauth: oauthOf(server),
          authorized: false,
          status: "idle",
        }));

      const [runtime, integrations] = await Promise.all([
        deps.host.mcp.list(directory).catch(() => []),
        deps.host.integration.list(directory).catch(() => []),
      ]);
      const statusByName = new Map(runtime.map((entry) => [entry.name, entry.status]));
      return servers.map((server) => {
        const oauth = oauthOf(server);
        const integration = integrations.find(
          (entry) => entry.metadata?.source === "mcp" && entry.name === server.name,
        );
        const connection = integration?.connections.find((entry) => entry.type === "credential");
        return {
          name: server.name,
          url: server.config.url,
          oauth,
          authorized: !oauth || Boolean(connection && connection.status?.status !== "needs_auth"),
          status: statusByName.get(server.name) ?? "idle",
        };
      });
    },

    async authorize(userId: string, name: string): Promise<McpAuth | undefined> {
      const directory = deps.directoryOf(userId);
      const server = serverFor(name);
      if (!directory || !server) return undefined;
      await ensureAdded(directory, server);
      const integration = await integrationFor(directory, name);
      const method = integration?.methods.find((entry) => entry.type === "oauth");
      if (!integration || !method) return undefined;
      const attempt = await deps.host.integration.oauthConnect({
        directory,
        integrationID: integration.id,
        methodID: method.id,
      });
      return {
        attemptID: attempt.attemptID,
        url: attempt.url,
        instructions: attempt.instructions,
        mode: attempt.mode,
      };
    },

    async authorizeStatus(userId: string, name: string, attemptID: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return undefined;
      return deps.host.integration.oauthStatus({
        directory,
        integrationID: integration.id,
        attemptID,
      });
    },

    async authorizeComplete(userId: string, name: string, attemptID: string, code?: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return false;
      await deps.host.integration.oauthComplete({
        directory,
        integrationID: integration.id,
        attemptID,
        ...(code === undefined ? {} : { code }),
      });
      return true;
    },

    async authorizeCancel(userId: string, name: string, attemptID: string) {
      const directory = deps.directoryOf(userId);
      const integration = directory ? await integrationFor(directory, name) : undefined;
      if (!directory || !integration) return;
      await deps.host.integration.oauthCancel({
        directory,
        integrationID: integration.id,
        attemptID,
      });
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
