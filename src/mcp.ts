import { createHash } from "node:crypto";
import type { Host, IntegrationSummary, McpConfig } from "./host.ts";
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

const SDK_OAUTH_NAME_PREFIX = "_bv1_";
const sdkNameFor = (userId: string, server: McpServer, personal: boolean): string => {
  if (server.config.oauth === false) return server.name;
  const identity = JSON.stringify([userId, personal ? "personal" : "global", server.name, server.config.url]);
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 24);
  return `${SDK_OAUTH_NAME_PREFIX}${hash}`;
};

const mcpIntegration = (integrations: IntegrationSummary[], integrationID: string | undefined) =>
  integrations.find((entry) => entry.metadata?.source === "mcp" && entry.id === integrationID);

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
  const pending = new Map<string, {
    userId: string;
    name: string;
    integrationID: string;
    attemptID: string;
    expires: number;
  }>();
  const runtimeUpdates = new Map<string, Promise<void>>();
  const updateRuntime = <Args extends unknown[], Result>(
    update: (userId: string, ...args: Args) => Promise<Result>,
  ) => (userId: string, ...args: Args): Promise<Result> => {
    const result = (runtimeUpdates.get(userId) ?? Promise.resolve()).then(() => update(userId, ...args));
    // A replacement must finish disconnecting the old name before another update can reconnect it.
    const settled = result.then(() => {}, () => {});
    runtimeUpdates.set(userId, settled);
    void settled.then(() => {
      if (runtimeUpdates.get(userId) === settled) runtimeUpdates.delete(userId);
    });
    return result;
  };
  const forgetExpired = () => {
    const now = Date.now();
    for (const [state, entry] of pending) if (entry.expires <= now) pending.delete(state);
  };

  const viewFor = (userId: string) => {
    const personalServers = deps.store.listUserMcpServers(userId);
    const personal = new Set(personalServers.map((server) => server.name));
    const merged = new Map(deps.store.listMcpServers().map((server) => [server.name, server]));
    for (const server of personalServers) merged.set(server.name, server);
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)).map((server) => {
      const isPersonal = personal.has(server.name);
      const sdkName = sdkNameFor(userId, server, isPersonal);
      const collision = server.config.oauth !== false && merged.get(sdkName)?.config.oauth === false;
      return { ...server, personal: isPersonal, sdkName: collision ? undefined : sdkName };
    });
  };

  const serverFor = (userId: string, name: string) =>
    viewFor(userId).find((server) => server.name === name);

  const disabledOf = (server: McpServer, userDisabled: Set<string>) =>
    Boolean(server.config.disabled) || userDisabled.has(server.name);

  const disconnect = (directory: string, name: string) => deps.host.mcp.disconnect({ directory, server: name });

  const withRedirect = (config: McpConfig): McpConfig => {
    if (!deps.redirectUri || config.type !== "remote" || config.oauth === false) return config;
    return { ...config, oauth: { redirect_uri: deps.redirectUri, ...config.oauth } } as McpConfig;
  };

  const ensureAdded = async (directory: string, server: McpServer, sdkName: string, disabled = false) => {
    const config = withRedirect(server.config as McpConfig);
    await deps.host.mcp.add({
      directory,
      server: sdkName,
      config: disabled ? { ...config, disabled: true } : config,
    });
  };

  const oauthTarget = async (userId: string, name: string, expectedSdkName?: string) => {
    const directory = deps.directoryOf(userId);
    const server = serverFor(userId, name);
    const sdkName = server?.sdkName;
    if (!directory || !sdkName || server.config.oauth === false) return undefined;
    if (expectedSdkName !== undefined && sdkName !== expectedSdkName) return undefined;
    const runtime = await deps.host.mcp.list(directory);
    const integrationID = runtime.find((entry) => entry.name === sdkName)?.integrationID;
    if (!integrationID || serverFor(userId, name)?.sdkName !== sdkName) return undefined;
    return { directory, integrationID };
  };

  const completeAttempt = async (
    userId: string,
    name: string,
    attemptID: string,
    code?: string,
    expectedIntegrationID?: string,
  ) => {
    const target = await oauthTarget(userId, name);
    if (!target || (expectedIntegrationID !== undefined && target.integrationID !== expectedIntegrationID)) return false;
    await deps.host.integration.oauthComplete({
      ...target,
      attemptID,
      ...(code === undefined ? {} : { code }),
    });
    return true;
  };

  const addForAuthorization = updateRuntime(async (userId: string, name: string) => {
    const directory = deps.directoryOf(userId);
    const server = serverFor(userId, name);
    if (!directory || !server?.sdkName || server.config.oauth === false) return undefined;
    await ensureAdded(directory, server, server.sdkName, disabledOf(server, deps.store.listMcpDisabled(userId)));
    return server.sdkName;
  });

  return {
    prepare: updateRuntime(async (userId: string, directory: string): Promise<void> => {
      const disabled = deps.store.listMcpDisabled(userId);
      const servers = viewFor(userId).filter((server) => !disabledOf(server, disabled));
      const visible = new Map(servers.map((server) => [server.sdkName, server.config.oauth !== false]));
      const runtime = await deps.host.mcp.list(directory);
      for (const entry of runtime) {
        const oauth = visible.get(entry.name);
        if (entry.status !== "disabled" && (oauth === undefined || (!oauth && entry.integrationID))) {
          await disconnect(directory, entry.name);
        }
      }
      for (const server of servers) {
        const { sdkName } = server;
        if (!sdkName) {
          console.error(`mcp ${server.name} prepare failed: SDK registration name conflicts with a configured MCP`);
          continue;
        }
        try {
          await ensureAdded(directory, server, sdkName);
          await deps.host.mcp.connect({ directory, server: sdkName });
        } catch (err) {
          console.error(`mcp ${server.name} prepare failed:`, err);
        }
      }
    }),

    async list(userId: string): Promise<McpStatus[]> {
      const servers = viewFor(userId);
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
          personal: server.personal,
          status: "idle",
        }));

      const [runtime, integrations] = await Promise.all([
        deps.host.mcp.list(directory).catch(() => []),
        deps.host.integration.list(directory).catch(() => []),
      ]);
      const runtimeByName = new Map(runtime.map((entry) => [entry.name, entry]));
      return servers.map((server) => {
        const oauth = oauthOf(server);
        const isDisabled = disabledOf(server, disabled);
        const registered = server.sdkName ? runtimeByName.get(server.sdkName) : undefined;
        const runtimeStatus = !oauth && registered?.integrationID ? undefined : registered?.status;
        const status = runtimeStatus === "disabled" && !isDisabled ? "idle" : runtimeStatus ?? "idle";
        const integration = mcpIntegration(integrations, registered?.integrationID);
        const connection = integration?.connections.find((entry) => entry.type === "credential");
        return {
          name: server.name,
          url: server.config.url,
          oauth,
          authorized:
            !oauth || (Boolean(connection && connection.status?.status !== "needs_auth") && status !== "needs_auth"),
          disabled: isDisabled,
          configDisabled: Boolean(server.config.disabled),
          personal: server.personal,
          status,
        };
      });
    },

    async authorize(userId: string, name: string): Promise<McpAuth | undefined> {
      const sdkName = await addForAuthorization(userId, name);
      if (!sdkName) return undefined;
      const target = await oauthTarget(userId, name, sdkName);
      if (!target) return undefined;
      const integration = mcpIntegration(await deps.host.integration.list(target.directory), target.integrationID);
      const method = integration?.methods.find((entry) => entry.type === "oauth");
      if (!method || serverFor(userId, name)?.sdkName !== sdkName) return undefined;
      const attempt = await deps.host.integration.oauthConnect({
        ...target,
        methodID: method.id,
      });
      forgetExpired();
      const state = URL.parse(attempt.url)?.searchParams.get("state");
      if (state) pending.set(state, {
        userId, name, integrationID: target.integrationID, attemptID: attempt.attemptID,
        expires: Date.now() + ATTEMPT_TTL_MS,
      });
      return {
        attemptID: attempt.attemptID,
        url: attempt.url,
        instructions: attempt.instructions,
        mode: attempt.mode,
      };
    },

    async authorizeStatus(userId: string, name: string, attemptID: string) {
      const target = await oauthTarget(userId, name);
      if (!target) return undefined;
      return deps.host.integration.oauthStatus({ ...target, attemptID });
    },

    async authorizeComplete(userId: string, name: string, attemptID: string, code?: string) {
      return completeAttempt(userId, name, attemptID, code);
    },

    /** Hands a current, unused browser callback to the SDK. */
    async authorizeCallback(query: string): Promise<boolean> {
      forgetExpired();
      if (!deps.redirectUri) return false;
      const callbackUrl = `${deps.redirectUri}${query}`;
      const state = URL.parse(callbackUrl)?.searchParams.get("state");
      const entry = state ? pending.get(state) : undefined;
      if (!state || !entry) return false;
      pending.delete(state);
      return completeAttempt(entry.userId, entry.name, entry.attemptID, callbackUrl, entry.integrationID);
    },

    async authorizeCancel(userId: string, name: string, attemptID: string) {
      const target = await oauthTarget(userId, name);
      if (!target) return;
      await deps.host.integration.oauthCancel({ ...target, attemptID });
    },

    setDisabled: updateRuntime(async (userId: string, name: string, disabled: boolean): Promise<boolean> => {
      const server = serverFor(userId, name);
      if (!server) return false;
      if (disabled && server.config.disabled) return true;
      if (!disabled && server.config.disabled) return false;
      deps.store.setMcpDisabled(userId, name, disabled);
      const directory = deps.directoryOf(userId);
      if (directory && server.sdkName) {
        if (disabled) await disconnect(directory, server.sdkName).catch(() => {});
        else {
          await ensureAdded(directory, server, server.sdkName);
          await deps.host.mcp.connect({ directory, server: server.sdkName }).catch(() => {});
        }
      }
      return true;
    }),

    add: updateRuntime(async (userId: string, input: McpAddInput) => {
      const config = configFor(input);
      if (!config) return "invalid" as const;
      const previous = serverFor(userId, input.name);
      if (previous?.personal) return "exists" as const;

      const directory = deps.directoryOf(userId);
      const newServer = { name: input.name, config };
      if (directory && previous?.sdkName && previous.sdkName !== sdkNameFor(userId, newServer, true)) {
        const runtime = await deps.host.mcp.list(directory);
        if (runtime.some((entry) => entry.name === previous.sdkName && entry.status !== "disabled")) {
          await disconnect(directory, previous.sdkName);
        }
      }

      deps.store.addUserMcpServer(userId, newServer);
      const server = serverFor(userId, input.name);
      if (directory && server) {
        try {
          if (!server.sdkName) throw new Error("SDK registration name conflicts with a configured MCP");
          if (!disabledOf(server, deps.store.listMcpDisabled(userId))) {
            await ensureAdded(directory, server, server.sdkName);
            await deps.host.mcp.connect({ directory, server: server.sdkName });
          }
        } catch (err) {
          console.error(`mcp ${input.name} connect failed:`, err);
        }
      }
      return "ok" as const;
    }),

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

    remove: updateRuntime(async (userId: string, name: string): Promise<boolean> => {
      const server = serverFor(userId, name);
      if (!server?.personal) return false;
      deps.store.removeUserMcpServer(userId, name);
      deps.store.setMcpDisabled(userId, name, false);
      const directory = deps.directoryOf(userId);
      if (directory && server.sdkName) await disconnect(directory, server.sdkName).catch(() => {});
      return true;
    }),
  };
}

export type McpAccess = ReturnType<typeof createMcpAccess>;
