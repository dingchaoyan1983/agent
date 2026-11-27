import type { Host, HostEvent, McpOutcome } from "../../src/host.ts";

// In-memory Host. Events have a single-consumer queue: unlike the real SDK, which broadcasts to every subscriber,
// concurrent subscribers here compete for events. Emit one terminal event per Run a test starts.
export type FakeHostOptions = {
  mcp?: Record<string, McpOutcome>;
  failForms?: boolean;
  messages?: unknown[];
};

export function createFakeHost(options: FakeHostOptions = {}) {
  const log = {
    created: [] as unknown[],
    prompts: [] as unknown[],
    interrupts: [] as string[],
    replies: [] as unknown[],
    cancels: [] as unknown[],
    connects: [] as unknown[],
    messageQueries: [] as unknown[],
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
    },
    forms: {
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
      connect: async (input) => {
        log.connects.push(input);
        return options.mcp?.[input.server] ?? "connected";
      },
    },
    messages: {
      list: async (input) => {
        log.messageQueries.push(input);
        return { data: options.messages ?? [], cursor: {} };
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
