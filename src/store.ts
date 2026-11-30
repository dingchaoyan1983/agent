import { DatabaseSync } from "node:sqlite";

export type McpServer = {
  name: string;
  config: { type: "remote"; url: string; [key: string]: unknown };
};

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, config_json TEXT);
    CREATE TABLE IF NOT EXISTS mcp_user_servers (
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      config_json TEXT NOT NULL,
      PRIMARY KEY (user_id, name)
    );
    CREATE TABLE IF NOT EXISTS mcp_user_disabled (
      user_id TEXT NOT NULL,
      server TEXT NOT NULL,
      PRIMARY KEY (user_id, server)
    );
  `);
  // One-time migration: session ownership and workspace paths are derived; old deployments can drop these tables safely.
  db.exec("DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS workspaces;");
  // Older databases created the table with url/oauth_json. Keep the columns, add the new one and backfill.
  const columns = db.prepare("PRAGMA table_info(mcp_servers)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "config_json")) {
    db.exec("ALTER TABLE mcp_servers ADD COLUMN config_json TEXT");
    db.exec("UPDATE mcp_servers SET config_json = json_object('type', 'remote', 'url', url) WHERE config_json IS NULL");
  }
  const run = (sql: string) => db.prepare(sql);

  return {
    close: () => db.close(),
    addMcpServer: (server: McpServer) => {
      run("INSERT OR REPLACE INTO mcp_servers (name, config_json) VALUES (?, ?)").run(
        server.name,
        JSON.stringify(server.config),
      );
    },
    removeMcpServer: (name: string) => {
      run("DELETE FROM mcp_servers WHERE name = ?").run(name);
    },
    listMcpServers: (): McpServer[] =>
      run("SELECT name, config_json FROM mcp_servers ORDER BY name")
        .all()
        .map((row) => ({
          name: row.name as string,
          config: JSON.parse(row.config_json as string) as McpServer["config"],
        })),
    addUserMcpServer: (userId: string, server: McpServer) => {
      run("INSERT OR REPLACE INTO mcp_user_servers (user_id, name, config_json) VALUES (?, ?, ?)").run(
        userId,
        server.name,
        JSON.stringify(server.config),
      );
    },
    listUserMcpServers: (userId: string): McpServer[] =>
      run("SELECT name, config_json FROM mcp_user_servers WHERE user_id = ? ORDER BY name")
        .all(userId)
        .map((row) => ({
          name: row.name as string,
          config: JSON.parse(row.config_json as string) as McpServer["config"],
        })),
    removeUserMcpServer: (userId: string, name: string) => {
      run("DELETE FROM mcp_user_servers WHERE user_id = ? AND name = ?").run(userId, name);
    },
    setMcpDisabled: (userId: string, server: string, disabled: boolean) => {
      if (disabled) run("INSERT OR REPLACE INTO mcp_user_disabled (user_id, server) VALUES (?, ?)").run(userId, server);
      else run("DELETE FROM mcp_user_disabled WHERE user_id = ? AND server = ?").run(userId, server);
    },
    listMcpDisabled: (userId: string): Set<string> =>
      new Set(
        run("SELECT server FROM mcp_user_disabled WHERE user_id = ?")
          .all(userId)
          .map((row) => row.server as string),
      ),
  };
}

export type Store = ReturnType<typeof openStore>;
