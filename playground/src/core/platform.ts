export type Platform = {
  eventStream(url: string): {
    onmessage: ((event: { data: string }) => void) | null;
    close(): void;
  };
  storage: {
    get(key: string): string | null;
    set(key: string, value: string): void;
    remove(key: string): void;
  };
};
