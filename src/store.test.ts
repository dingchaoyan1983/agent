import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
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

  it("drops legacy sessions and workspaces tables on open", () => {
    const path = join(tmpdir(), `bv-store-${randomUUID()}.db`);
    const legacy = new DatabaseSync(path);
    legacy.exec("CREATE TABLE sessions (session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL)");
    legacy.exec("CREATE TABLE workspaces (user_id TEXT PRIMARY KEY, directory TEXT NOT NULL)");
    legacy.prepare("INSERT INTO workspaces (user_id, directory) VALUES (?, ?)").run("alice", "/ws/alice");
    legacy.close();

    const store = openStore(path);
    store.addMcpServer({ name: "plain", url: "http://a", oauth: null });
    expect(store.listMcpServers().map((s) => s.name)).toEqual(["plain"]);
    store.close();

    const raw = new DatabaseSync(path);
    const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    raw.close();
    expect(tables.map((t) => t.name).filter((name) => name === "sessions" || name === "workspaces")).toEqual([]);
  });
});
