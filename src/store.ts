import { DatabaseSync } from "node:sqlite";

export type McpServer = {
  name: string;
  config: { type: "remote"; url: string; [key: string]: unknown };
};

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, config_json TEXT);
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
    addMcpServer: (server: McpServer) =>
      run("INSERT OR REPLACE INTO mcp_servers (name, config_json) VALUES (?, ?)").run(
        server.name,
        JSON.stringify(server.config),
      ),
    listMcpServers: (): McpServer[] =>
      run("SELECT name, config_json FROM mcp_servers ORDER BY name")
        .all()
        .map((row) => ({
          name: row.name as string,
          config: JSON.parse(row.config_json as string) as McpServer["config"],
        })),
  };
}

export type Store = ReturnType<typeof openStore>;
