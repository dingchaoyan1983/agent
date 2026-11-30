import type { Host, McpConfig } from "./host.ts";
import type { McpServer, Store } from "./store.ts";

export type McpStatus = {
  name: string;
  url: string;
  oauth: boolean;
  authorized: boolean;
  disabled: boolean;
  configDisabled: boolean;
  personal: boolean;
  status: string;
};

export type McpAuth = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export const OAUTH_CALLBACK_PATH = "/mcp/oauth/callback";
const ATTEMPT_TTL_MS = 10 * 60_000;

/**
 * The redirect_uri to hand the SDK, or undefined to keep its loopback default. The SDK also binds any explicit
 * port in redirect_uri on 127.0.0.1, which would collide with the gateway's own port, so only portless URLs qualify.
 */
export const oauthRedirectUri = (publicBaseUrl: string): string | undefined =>
  URL.parse(publicBaseUrl)?.port === "" ? `${publicBaseUrl.replace(/\/+$/, "")}${OAUTH_CALLBACK_PATH}` : undefined;

const isHttpUrl = (value: string) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol);

export type McpAddInput = { name: string; url: string; oauth: boolean; auth_server_metadata_url?: string };

/** The config for a new MCP server, or undefined when the input is invalid. */
const configFor = (input: McpAddInput) => {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(input.name)) return undefined;
  if (!isHttpUrl(input.url)) return undefined;
  const metadataUrl = input.auth_server_metadata_url;
  if (metadataUrl !== undefined && (!input.oauth || !isHttpUrl(metadataUrl))) return undefined;
  return {
    type: "remote" as const,
    url: input.url,
    ...(input.oauth
      ? { oauth: metadataUrl ? { auth_server_metadata_url: metadataUrl } : {} }
      : { oauth: false }),
  };
};

export function createMcpAccess(deps: {
  host: Pick<Host, "mcp" | "integration">;
  store: Pick<
    Store,
    | "listMcpServers"
    | "addMcpServer"
    | "removeMcpServer"
    | "listUserMcpServers"
    | "addUserMcpServer"
    | "removeUserMcpServer"
    | "setMcpDisabled"
    | "listMcpDisabled"
  >;
  directoryOf: (userId: string) => string | undefined;
  /** Public URL the authorization server redirects the browser to; unset keeps the SDK's loopback default. */
  redirectUri?: string;
}) {
  const pending = new Map<string, { userId: string; name: string; attemptID: string; expires: number }>();
  const forgetExpired = () => {
    const now = Date.now();
    for (const [state, entry] of pending) if (entry.expires <= now) pending.delete(state);
  };

  const viewFor = (userId: string) => {
    const personalServers = deps.store.listUserMcpServers(userId);
    const personal = new Set(personalServers.map((server) => server.name));
    const merged = new Map(deps.store.listMcpServers().map((server) => [server.name, server]));
    for (const server of personalServers) merged.set(server.name, server);
    return { servers: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)), personal };
  };

  const serverFor = (userId: string, name: string) =>
    viewFor(userId).servers.find((server) => server.name === name);

  const disabledOf = (server: McpServer, userDisabled: Set<string>) =>
    Boolean(server.config.disabled) || userDisabled.has(server.name);

  const disconnectQuietly = (directory: string, name: string) =>
    deps.host.mcp.disconnect({ directory, server: name }).catch(() => {});

  const withRedirect = (config: McpConfig): McpConfig => {
    if (!deps.redirectUri || config.type !== "remote" || config.oauth === false) return config;
    return { ...config, oauth: { redirect_uri: deps.redirectUri, ...config.oauth } } as McpConfig;
  };

  const ensureAdded = async (directory: string, server: { name: string; config: McpConfig }) => {
    await deps.host.mcp.add({
      directory,
      server: server.name,
      config: withRedirect(server.config as McpConfig),
    });
  };

  const integrationFor = async (directory: string, name: string) => {
    const integrations = await deps.host.integration.list(directory);
    return integrations.find((entry) => entry.metadata?.source === "mcp" && entry.name === name);
  };

  const completeAttempt = async (userId: string, name: string, attemptID: string, code?: string) => {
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
  };

  return {
    async prepare(userId: string, directory: string): Promise<void> {
      const disabled = deps.store.listMcpDisabled(userId);
      const servers = viewFor(userId).servers;
      const visible = new Set(servers.map((server) => server.name));
      const runtime = await deps.host.mcp.list(directory).catch(() => []);
      for (const entry of runtime) {
        if (!visible.has(entry.name) && entry.status !== "disabled") await disconnectQuietly(directory, entry.name);
      }
      for (const server of servers) {
        if (disabledOf(server, disabled)) {
          await disconnectQuietly(directory, server.name);
          continue;
        }
        try {
          await ensureAdded(directory, server);
          await deps.host.mcp.connect({ directory, server: server.name });
        } catch (err) {
          console.error(`mcp ${server.name} prepare failed:`, err);
        }
      }
    },

    async list(userId: string): Promise<McpStatus[]> {
      const { servers, personal } = viewFor(userId);
      if (servers.length === 0) return [];
      const directory = deps.directoryOf(userId);
      const disabled = deps.store.listMcpDisabled(userId);
      const oauthOf = (server: McpServer) => server.config.oauth !== false;

      if (!directory)
        return servers.map((server) => ({
          name: server.name,
          url: server.config.url,
          oauth: oauthOf(server),
          authorized: false,
          disabled: disabledOf(server, disabled),
          configDisabled: Boolean(server.config.disabled),
          personal: personal.has(server.name),
          status: "idle",
        }));

      const [runtime, integrations] = await Promise.all([
        deps.host.mcp.list(directory).catch(() => []),
        deps.host.integration.list(directory).catch(() => []),
      ]);
      const statusByName = new Map(runtime.map((entry) => [entry.name, entry.status]));
      return servers.map((server) => {
        const oauth = oauthOf(server);
        const status = statusByName.get(server.name) ?? "idle";
        const integration = integrations.find(
          (entry) => entry.metadata?.source === "mcp" && entry.name === server.name,
        );
        const connection = integration?.connections.find((entry) => entry.type === "credential");
        return {
          name: server.name,
          url: server.config.url,
          oauth,
          authorized:
            !oauth || (Boolean(connection && connection.status?.status !== "needs_auth") && status !== "needs_auth"),
          disabled: disabledOf(server, disabled) || status === "disabled",
          configDisabled: Boolean(server.config.disabled),
          personal: personal.has(server.name),
          status,
        };
      });
    },

    async authorize(userId: string, name: string): Promise<McpAuth | undefined> {
      const directory = deps.directoryOf(userId);
      const server = serverFor(userId, name);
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
      forgetExpired();
      const state = URL.parse(attempt.url)?.searchParams.get("state");
      if (state) pending.set(state, { userId, name, attemptID: attempt.attemptID, expires: Date.now() + ATTEMPT_TTL_MS });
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
      return completeAttempt(userId, name, attemptID, code);
    },

    /** Hands the browser's callback to the SDK; `query` is the callback's query string. False when its state is unknown, expired or already used. */
    async authorizeCallback(query: string): Promise<boolean> {
      forgetExpired();
      if (!deps.redirectUri) return false;
      const callbackUrl = `${deps.redirectUri}${query}`;
      const state = URL.parse(callbackUrl)?.searchParams.get("state");
      const entry = state ? pending.get(state) : undefined;
      if (!state || !entry) return false;
      pending.delete(state);
      return completeAttempt(entry.userId, entry.name, entry.attemptID, callbackUrl);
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

    async setDisabled(userId: string, name: string, disabled: boolean): Promise<boolean> {
      const server = serverFor(userId, name);
      if (!server) return false;
      if (disabled && server.config.disabled) return true;
      if (!disabled && server.config.disabled) return false;
      deps.store.setMcpDisabled(userId, name, disabled);
      const directory = deps.directoryOf(userId);
      if (directory) {
        if (disabled) await disconnectQuietly(directory, name);
        else {
          await ensureAdded(directory, server);
          await deps.host.mcp.connect({ directory, server: name }).catch(() => {});
        }
      }
      return true;
    },

    async add(userId: string, input: McpAddInput) {
      const config = configFor(input);
      if (!config) return "invalid" as const;
      if (viewFor(userId).personal.has(input.name)) return "exists" as const;

      deps.store.addUserMcpServer(userId, { name: input.name, config });
      const directory = deps.directoryOf(userId);
      if (directory) {
        try {
          await deps.host.mcp.add({ directory, server: input.name, config: config as McpConfig });
          await deps.host.mcp.connect({ directory, server: input.name });
        } catch (err) {
          console.error(`mcp ${input.name} connect failed:`, err);
        }
      }
      return "ok" as const;
    },

    async addGlobal(input: McpAddInput) {
      const config = configFor(input);
      if (!config) return "invalid" as const;
      if (deps.store.listMcpServers().some((server) => server.name === input.name)) return "exists" as const;
      deps.store.addMcpServer({ name: input.name, config });
      return "ok" as const;
    },

    removeGlobal(name: string): boolean {
      if (!deps.store.listMcpServers().some((server) => server.name === name)) return false;
      deps.store.removeMcpServer(name);
      return true;
    },

    async remove(userId: string, name: string): Promise<boolean> {
      if (!viewFor(userId).personal.has(name)) return false;
      deps.store.removeUserMcpServer(userId, name);
      deps.store.setMcpDisabled(userId, name, false);
      const directory = deps.directoryOf(userId);
      if (directory) await disconnectQuietly(directory, name);
      return true;
    },
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
