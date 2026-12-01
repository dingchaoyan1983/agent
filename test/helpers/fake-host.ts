import type { Host, HostEvent, IntegrationSummary, McpOutcome } from "../../src/host.ts";

// In-memory Host. Events have a single-consumer queue: unlike the real SDK, which broadcasts to every subscriber,
// concurrent subscribers here compete for events. Emit one terminal event per Run a test starts.
export type FakeHostOptions = {
  mcp?: Record<string, McpOutcome>;
  mcpList?: Awaited<ReturnType<Host["mcp"]["list"]>>;
  integrations?: IntegrationSummary[];
  oauthUrl?: string;
  failForms?: boolean;
  messages?: unknown[];
  message?: unknown;
  forms?: unknown[];
  sessions?: unknown[];
  active?: string[];
  session?: {
    id: string;
    title?: string;
    location: { directory: string };
    time?: { created: number; updated: number; busy?: number; idle?: number; archived?: number };
  } | "missing";
  failRemove?: boolean;
};

export function createFakeHost(options: FakeHostOptions = {}) {
  const log = {
    created: [] as unknown[],
    prompts: [] as unknown[],
    interrupts: [] as string[],
    replies: [] as unknown[],
    cancels: [] as unknown[],
    formsList: [] as string[],
    connects: [] as unknown[],
    mcpAdds: [] as unknown[],
    oauthCompletes: [] as unknown[],
    disconnects: [] as unknown[],
    messageQueries: [] as unknown[],
    messageGets: [] as unknown[],
    sessionList: [] as unknown[],
    sessionGet: [] as string[],
    removes: [] as string[],
  };
  const queue: HostEvent[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    wake?.();
    wake = null;
  };

  async function* events(signal: AbortSignal): AsyncGenerator<HostEvent> {
    signal.addEventListener("abort", poke);
    try {
      for (;;) {
        if (signal.aborted) return;
        const next = queue.shift();
        if (next) {
          yield next;
          continue;
        }
        if (ended) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      signal.removeEventListener("abort", poke);
    }
  }

  const failForms = () => {
    if (options.failForms) throw new Error("form already answered");
  };

  const host: Host = {
    events,
    sessions: {
      create: async (input) => {
        log.created.push(input);
        return { id: "ses_1" };
      },
      prompt: async (input) => void log.prompts.push(input),
      interrupt: async (sessionId) => void log.interrupts.push(sessionId),
      list: async (input) => {
        log.sessionList.push(input);
        return { data: (options.sessions ?? []) as any[], cursor: {} };
      },
      active: async () => new Set(options.active ?? []),
      get: async (sessionId) => {
        log.sessionGet.push(sessionId);
        if (options.session === "missing") {
          const err = new Error("Session not found");
          err.name = "SessionNotFoundError";
          throw err;
        }
        return (options.session ?? {
          id: sessionId,
          location: { directory: "/ws/alice" },
          time: { created: 1, updated: 1 },
        }) as any;
      },
      remove: async (sessionId) => {
        if (options.failRemove) throw new Error("remove boom");
        log.removes.push(sessionId);
      },
    },
    forms: {
      list: async (sessionId) => {
        log.formsList.push(sessionId);
        return options.forms ?? [];
      },
      reply: async (input) => {
        failForms();
        log.replies.push(input);
      },
      cancel: async (input) => {
        failForms();
        log.cancels.push(input);
      },
    },
    mcp: {
      add: async (input) => {
        log.mcpAdds.push(input);
      },
      connect: async (input) => {
        log.connects.push(input);
        return options.mcp?.[input.server] ?? "connected";
      },
      disconnect: async (input) => {
        log.disconnects.push(input);
      },
      list: async () => options.mcpList ?? [],
    },
    integration: {
      list: async () => options.integrations ?? [],
      oauthConnect: async () => ({ attemptID: "att_1", url: options.oauthUrl ?? "http://auth/1", instructions: "", mode: "auto" }),
      oauthStatus: async () => ({ status: "pending" }),
      oauthComplete: async (input) => {
        log.oauthCompletes.push(input);
      },
      oauthCancel: async () => {},
    },
    messages: {
      list: async (input) => {
        log.messageQueries.push(input);
        return { data: options.messages ?? [], cursor: {} };
      },
      get: async (input) => {
        log.messageGets.push(input);
        return options.message ?? null;
      },
    },
    close: async () => {},
  };

  return {
    host,
    log,
    emit: (...list: HostEvent[]) => {
      queue.push(...list);
      poke();
    },
    end: () => {
      ended = true;
      poke();
    },
  };
}

export type FakeHost = ReturnType<typeof createFakeHost>;
