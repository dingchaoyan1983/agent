import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "./store.ts";

describe("store", () => {
  it("round-trips the remote config", () => {
    const store = openStore(":memory:");
    store.addMcpServer({
      name: "a",
      config: { type: "remote", url: "http://a", headers: { X: "1" } },
    });
    expect(store.listMcpServers()).toEqual([
      { name: "a", config: { type: "remote", url: "http://a", headers: { X: "1" } } },
    ]);
    store.close();
  });

  it("removes a global MCP server by name", () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "a", config: { type: "remote", url: "http://a" } });
    store.addMcpServer({ name: "b", config: { type: "remote", url: "http://b" } });

    store.removeMcpServer("a");
    store.removeMcpServer("missing");

    expect(store.listMcpServers().map((server) => server.name)).toEqual(["b"]);
    store.close();
  });

  it("backfills config_json from the legacy url column", () => {
    const path = join(tmpdir(), `bv-store-${randomUUID()}.db`);
    const legacy = new DatabaseSync(path);
    legacy.exec("CREATE TABLE mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, oauth_json TEXT)");
    legacy.prepare("INSERT INTO mcp_servers (name, url, oauth_json) VALUES (?, ?, ?)").run("old", "http://old", null);
    legacy.close();

    const store = openStore(path);
    expect(store.listMcpServers()).toEqual([{ name: "old", config: { type: "remote", url: "http://old" } }]);
    store.close();
  });

  it("keeps personal MCP servers and disable flags per user", () => {
    const store = openStore(":memory:");
    store.addUserMcpServer("alice", { name: "mine", config: { type: "remote", url: "http://a" } });
    store.addUserMcpServer("bob", { name: "mine", config: { type: "remote", url: "http://b" } });
    store.setMcpDisabled("alice", "mine", true);

    expect(store.listUserMcpServers("alice").map((server) => server.config.url)).toEqual(["http://a"]);
    expect(store.listUserMcpServers("bob").map((server) => server.config.url)).toEqual(["http://b"]);
    expect(store.listMcpDisabled("alice")).toEqual(new Set(["mine"]));
    expect(store.listMcpDisabled("bob")).toEqual(new Set());

    store.removeUserMcpServer("alice", "mine");
    expect(store.listUserMcpServers("alice")).toEqual([]);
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
    store.addMcpServer({ name: "plain", config: { type: "remote", url: "http://a" } });
    expect(store.listMcpServers().map((server) => server.name)).toEqual(["plain"]);
    store.close();

    const raw = new DatabaseSync(path);
    const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    raw.close();
    expect(tables.map((t) => t.name).filter((name) => name === "sessions" || name === "workspaces")).toEqual([]);
  });
});
