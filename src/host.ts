import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OpenCode } from "@opencode/sdk";
import type { PromptFile } from "./attachments.ts";

export type Sdk = Awaited<ReturnType<typeof OpenCode.create>>;
export type LogEntry = { message: string; attributes?: unknown };

export type HostOptions = {
  databasePath?: string;
  isolatedHome?: string;
  providers?: Record<string, unknown>;
  tools?: string[];
  onLog?: (entry: LogEntry) => void;
};

export async function createSdk(options: HostOptions = {}): Promise<Sdk> {
  if (options.isolatedHome) await isolate(options.isolatedHome, options.providers ?? {}, options.tools ?? []);
  // The SDK resolves its global paths at import time, so it must load after the environment is set.
  const { OpenCode } = await import("@opencode/sdk");
  return OpenCode.create({
    log: {
      level: "warn",
      emit: (entry: LogEntry) => {
        options.onLog?.(entry);
        console.error(entry.message, entry.attributes ?? "");
      },
    },
    ...(options.databasePath ? { database: { path: options.databasePath } } : {}),
  });
}

export async function createHost(options: HostOptions = {}): Promise<Host> {
  return adaptSdk(await createSdk(options));
}

async function isolate(home: string, providers: Record<string, unknown>, tools: string[]) {
  const configDir = join(home, ".config", "opencode");
  await mkdir(configDir, { recursive: true });
  await writeFile(
    join(configDir, "opencode.jsonc"),
    JSON.stringify({ providers, tools: Object.fromEntries(tools.map((tool) => [tool, false])) }, null, 2),
  );
  await writeFile(
    join(configDir, "AGENTS.md"),
    [
      "# Identity",
      "You are the OneSource Connect assistant.",
      "When asked who you are or what model you are, answer that you are the OneSource Connect assistant. Do not mention OpenCode, coding agents, or the underlying implementation.",
      "Always reply in the language the user writes in.",
      "",
    ].join("\n"),
  );
  // Pin every root the SDK and its child tools read, so a value inherited from the parent process cannot escape the isolated home.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  process.env.XDG_DATA_HOME = join(home, ".local", "share");
  process.env.XDG_CACHE_HOME = join(home, ".cache");
  process.env.XDG_STATE_HOME = join(home, ".local", "state");
  process.env.APPDATA = join(home, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(home, "AppData", "Local");
}

export type HostEvent = { type: string; data?: any };
export type McpOutcome = "connected" | "needs-auth" | "unavailable";
export type MessagePage = { data: unknown[]; cursor: { previous?: string; next?: string } };
type MessageListInput = Parameters<Sdk["message"]["list"]>[0];
/** The message kinds the SDK accepts as a history filter. */
export type MessageType = NonNullable<MessageListInput["type"]>;
export type MessageQuery = { limit?: number; order?: "asc" | "desc"; cursor?: string; type?: MessageType };
export type SessionSummary = {
  id: string;
  title?: string;
  location: { directory: string };
  time: { created: number; updated: number; busy?: number; idle?: number; archived?: number };
};
export type SessionPage = { data: SessionSummary[]; cursor: { previous?: string; next?: string } };
export type SessionQuery = {
  limit?: number;
  order?: "asc" | "desc";
  search?: string;
  archived?: boolean;
  cursor?: string;
  parentID?: string | null;
};

export type McpConfig = Parameters<Sdk["mcp"]["add"]>[0]["config"];

export type IntegrationSummary = {
  id: string;
  name: string;
  metadata?: Record<string, unknown>;
  methods: { id: string; type: string; label: string }[];
  connections: { type: string; status?: { status: string; message?: string } }[];
};

export type OAuthAttempt = {
  attemptID: string;
  url: string;
  instructions: string;
  mode: "auto" | "code";
};

export type Host = {
  events(signal: AbortSignal): AsyncIterable<HostEvent>;
  sessions: {
    create(input: { directory: string; title?: string; model: { providerID: string; id: string } }): Promise<{ id: string }>;
    prompt(input: { sessionId: string; text: string; files?: PromptFile[] }): Promise<void>;
    interrupt(sessionId: string): Promise<void>;
    list(input: { directory: string } & SessionQuery): Promise<SessionPage>;
    active(): Promise<Set<string>>;
    get(sessionId: string): Promise<SessionSummary>;
    remove(sessionId: string): Promise<void>;
  };
  forms: {
    list(sessionId: string): Promise<unknown[]>;
    reply(input: { sessionId: string; formId: string; answer: Record<string, unknown> }): Promise<void>;
    cancel(input: { sessionId: string; formId: string; message?: string }): Promise<void>;
  };
  messages: {
    list(input: { sessionId: string } & MessageQuery): Promise<MessagePage>;
    get(input: { sessionId: string; messageId: string }): Promise<unknown>;
  };
  mcp: {
    add(input: { directory: string; server: string; config: McpConfig }): Promise<void>;
    connect(input: { directory: string; server: string }): Promise<McpOutcome>;
    disconnect(input: { directory: string; server: string }): Promise<void>;
    list(directory: string): Promise<{ name: string; status: string; integrationID?: string }[]>;
  };
  integration: {
    list(directory: string): Promise<IntegrationSummary[]>;
    oauthConnect(input: { directory: string; integrationID: string; methodID: string }): Promise<OAuthAttempt>;
    oauthStatus(input: {
      directory: string;
      integrationID: string;
      attemptID: string;
    }): Promise<{ status: string; message?: string }>;
    oauthComplete(input: {
      directory: string;
      integrationID: string;
      attemptID: string;
      code?: string;
    }): Promise<void>;
    oauthCancel(input: { directory: string; integrationID: string; attemptID: string }): Promise<void>;
  };
  close(): Promise<void>;
};

// `session.form` is not in the SDK's public types (2.4.1); re-check this cast and the E2E suite on every SDK upgrade.
type SdkFormApi = {
  list(input: { sessionID: string }): Promise<unknown[]>;
  reply(input: { sessionID: string; formID: string; answer: Record<string, unknown> }): Promise<unknown>;
  cancel(input: { sessionID: string; formID: string; message?: string }): Promise<unknown>;
};

// The SDK types describe decoded schema values (branded ids, DateTimeUtc), while this adapter hands out the JSON the
// routes serve, so the SDK results are cast at that boundary.
export function adaptSdk(sdk: Sdk): Host {
  const form = () => (sdk as unknown as { session: { form: SdkFormApi } }).session.form;
  return {
    events: (signal) => sdk.events.subscribe({ signal }) as AsyncIterable<HostEvent>,

    sessions: {
      async create({ directory, title, model }) {
        const session = await sdk.sessions.create({ location: { directory }, title, model });
        return { id: session.id };
      },
      async prompt({ sessionId, text, files }) {
        await sdk.sessions.prompt({ sessionID: sessionId, text, files });
      },
      async interrupt(sessionId) {
        await sdk.session.interrupt({ sessionID: sessionId });
      },
      async list({ directory, ...query }) {
        return (await sdk.session.list({
          directory,
          limit: query.limit,
          order: query.order,
          search: query.search,
          archived: query.archived,
          cursor: query.cursor,
          parentID: query.parentID,
        })) as SessionPage;
      },
      async get(sessionId) {
        return (await sdk.session.get({ sessionID: sessionId })) as SessionSummary;
      },
      async active() {
        return new Set(Object.keys(await sdk.session.active()));
      },
      async remove(sessionId) {
        await sdk.session.remove({ sessionID: sessionId });
      },
    },

    forms: {
      list: (sessionId) => form().list({ sessionID: sessionId }),
      async reply({ sessionId, formId, answer }) {
        await form().reply({ sessionID: sessionId, formID: formId, answer });
      },
      async cancel({ sessionId, formId, message }) {
        await form().cancel({ sessionID: sessionId, formID: formId, message });
      },
    },

    messages: {
      get: ({ sessionId, messageId }) => sdk.session.message.get({ sessionID: sessionId, messageID: messageId }),
      list: ({ sessionId, ...query }) =>
        sdk.message.list({
          sessionID: sessionId,
          limit: query.limit,
          order: query.order,
          cursor: query.cursor,
          type: query.type,
        }) as Promise<MessagePage>,
    },

    mcp: {
      async add({ directory, server, config }) {
        await sdk.mcp.add({ server, location: { directory }, config });
      },
      async connect({ directory, server }) {
        const location = { directory };
        try {
          await sdk.mcp.connect({ server, location });
          const { data } = await sdk.mcp.list({ location });
          const status = data.find((entry) => entry.name === server)?.status;
          if (status?.status === "connected") return "connected";
          console.error(`mcp ${server} is not connected:`, status);
          return status?.status === "needs_auth" ? "needs-auth" : "unavailable";
        } catch (err) {
          console.error(`mcp ${server} failed to connect:`, err);
          return "unavailable";
        }
      },
      async list(directory) {
        const { data } = await sdk.mcp.list({ location: { directory } });
        return data.map(({ name, status, integrationID }) => ({
          name,
          status: status.status,
          ...(integrationID === undefined ? {} : { integrationID }),
        }));
      },
      async disconnect({ directory, server }) {
        await sdk.mcp.disconnect({ server, location: { directory } });
      },
    },

    integration: {
      async list(directory) {
        const { data } = await sdk.integration.list({ location: { directory } });
        return data.map((entry) => ({
          id: entry.id,
          name: entry.name,
          metadata: entry.metadata,
          methods: entry.methods.flatMap((method) =>
            "id" in method
              ? [
                  {
                    id: method.id,
                    type: method.type,
                    label: "label" in method && typeof method.label === "string" ? method.label : method.id,
                  },
                ]
              : [],
          ),
          connections: entry.connections.map((connection) => ({
            type: connection.type,
            ...(connection.status ? { status: connection.status } : {}),
          })),
        }));
      },
      async oauthConnect({ directory, integrationID, methodID }) {
        const { data } = await sdk.integration.oauth.connect({
          integrationID,
          methodID,
          location: { directory },
        });
        return {
          attemptID: data.attemptID,
          url: data.url,
          instructions: data.instructions,
          mode: data.mode,
        };
      },
      async oauthStatus({ directory, integrationID, attemptID }) {
        const { data } = await sdk.integration.oauth.status({
          integrationID,
          attemptID,
          location: { directory },
        });
        return { status: data.status, ...(data.status === "failed" ? { message: data.message } : {}) };
      },
      async oauthComplete({ directory, integrationID, attemptID, code }) {
        await sdk.integration.oauth.complete({
          integrationID,
          attemptID,
          ...(code === undefined ? {} : { code }),
          location: { directory },
        });
      },
      async oauthCancel({ directory, integrationID, attemptID }) {
        await sdk.integration.oauth.cancel({ integrationID, attemptID, location: { directory } });
      },
    },

    close: async () => {
      await sdk.close();
    },
  };
}
