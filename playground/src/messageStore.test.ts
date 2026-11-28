import { describe, it, expect } from "vitest";
import { createMessageStore } from "./messageStore.ts";

describe("messageStore", () => {
  it("turns newest-first history into oldest-first display order", () => {
    const store = createMessageStore();
    store.load("ses_1", [{ type: "user", text: "新" }, { type: "user", text: "旧" }], "p1");
    const entry = store.get("ses_1");
    expect(entry?.messages).toEqual([
      { role: "user", text: "旧", id: undefined, files: undefined },
      { role: "user", text: "新", id: undefined, files: undefined },
    ]);
    expect(entry?.older).toBe("p1");
  });

  it("applies updates to one Session without touching another", () => {
    const store = createMessageStore();
    store.load("ses_1", [], null);
    store.load("ses_2", [], null);
    store.apply("ses_1", (messages) => [...messages, { role: "user", text: "hi" }]);
    expect(store.get("ses_1")?.messages).toHaveLength(1);
    expect(store.get("ses_2")?.messages).toHaveLength(0);
  });

  it("prepends older messages and keeps the cursor", () => {
    const store = createMessageStore();
    store.load("ses_1", [{ type: "user", text: "新" }], null);
    store.prepend("ses_1", [{ type: "user", text: "旧" }], "p0");
    expect(store.get("ses_1")?.messages.map((m) => m.role === "user" && m.text)).toEqual(["旧", "新"]);
    expect(store.get("ses_1")?.older).toBe("p0");
  });

  it("keeps streamed updates when an older page is prepended", () => {
    const store = createMessageStore();
    store.load("ses_1", [], null);
    store.apply("ses_1", (messages) => [
      ...messages,
      { role: "agent", reply: { parts: [{ kind: "text", key: "0", text: "流式" }], status: "streaming", forms: [] } },
    ]);
    store.prepend("ses_1", [{ type: "user", text: "旧" }], null);
    const messages = store.get("ses_1")?.messages ?? [];
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: "user", text: "旧" });
    expect(messages[1]).toMatchObject({ role: "agent" });
  });

  it("drops a Session's cache on clear", () => {
    const store = createMessageStore();
    store.load("ses_1", [], null);
    store.clear("ses_1");
    expect(store.get("ses_1")).toBeUndefined();
  });

  it("notifies subscribers on every change", () => {
    const store = createMessageStore();
    let count = 0;
    const unsubscribe = store.subscribe(() => count++);
    store.load("ses_1", [], null);
    store.apply("ses_1", (messages) => messages);
    unsubscribe();
    store.clear("ses_1");
    expect(count).toBe(2);
  });
});
