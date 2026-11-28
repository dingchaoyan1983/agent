import { mergeOlder, toMessages } from "./transcript.ts";
import type { Message } from "./reply.ts";

export type SessionMessages = { raw: unknown[]; messages: Message[]; older: string | null };

// raw is the server's stored history, while messages may hold newer streamed parts: never rebuild messages from raw.
export function createMessageStore() {
  const cache = new Map<string, SessionMessages>();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    get: (id: string) => cache.get(id),
    load(id: string, raw: unknown[], older: string | null) {
      cache.set(id, { raw, messages: toMessages(raw, true), older });
      emit();
    },
    clear(id: string) {
      cache.delete(id);
      emit();
    },
    apply(id: string, update: (messages: Message[]) => Message[]) {
      const entry = cache.get(id);
      if (!entry) return;
      cache.set(id, { ...entry, messages: update(entry.messages) });
      emit();
    },
    prepend(id: string, older: unknown[], cursor: string | null) {
      const entry = cache.get(id);
      if (!entry) return;
      cache.set(id, {
        raw: mergeOlder(entry.raw, older),
        messages: [...toMessages(older, true), ...entry.messages],
        older: cursor,
      });
      emit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type MessageStore = ReturnType<typeof createMessageStore>;
