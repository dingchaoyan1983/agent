import type { Platform } from "./core/platform.ts";

export const browserPlatform: Platform = {
  eventStream(url) {
    const source = new EventSource(url);
    return {
      get onmessage() {
        return source.onmessage as ((event: { data: string }) => void) | null;
      },
      set onmessage(handler) {
        source.onmessage = handler as unknown as ((this: EventSource, event: MessageEvent) => unknown) | null;
      },
      close: () => source.close(),
    };
  },
  storage: {
    get: (key) => localStorage.getItem(key),
    set: (key, value) => localStorage.setItem(key, value),
    remove: (key) => localStorage.removeItem(key),
  },
};
