import { describe, it, expect } from "vitest";
import { openStore } from "./store.ts";

describe("store", () => {
  it("round-trips MCP servers with and without OAuth config", () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "plain", url: "http://a", oauth: null });
    store.addMcpServer({
      name: "secure",
      url: "http://b",
      oauth: { authorizationUrl: "http://auth", tokenUrl: "http://token", clientId: "cid" },
    });
    expect(store.listMcpServers()).toEqual([
      { name: "plain", url: "http://a", oauth: null },
      { name: "secure", url: "http://b", oauth: { authorizationUrl: "http://auth", tokenUrl: "http://token", clientId: "cid" } },
    ]);
    store.close();
  });

  it("consumes an OAuth state exactly once", () => {
    const store = openStore(":memory:");
    store.saveState({ state: "s1", userId: "alice", server: "secure", verifier: "v" });
    expect(store.takeState("s1")).toEqual({ userId: "alice", server: "secure", verifier: "v" });
    expect(store.takeState("s1")).toBeUndefined();
    store.close();
  });

  it("records session ownership", () => {
    const store = openStore(":memory:");
    store.saveSession("ses_1", "alice");
    expect(store.sessionOwner("ses_1")).toBe("alice");
    expect(store.sessionOwner("ses_x")).toBeUndefined();
    store.close();
  });
});
