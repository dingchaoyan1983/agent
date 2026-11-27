import { DatabaseSync } from "node:sqlite";

export type OAuthConfig = { authorizationUrl: string; tokenUrl: string; clientId: string; scopes?: string };
export type McpServer = { name: string; url: string; oauth: OAuthConfig | null };
export type PendingState = { userId: string; server: string; verifier: string };

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_servers (name TEXT PRIMARY KEY, url TEXT NOT NULL, oauth_json TEXT);
    CREATE TABLE IF NOT EXISTS workspaces (user_id TEXT PRIMARY KEY, directory TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS credentials (user_id TEXT NOT NULL, server TEXT NOT NULL, ciphertext TEXT NOT NULL, PRIMARY KEY (user_id, server));
    CREATE TABLE IF NOT EXISTS oauth_states (state TEXT PRIMARY KEY, user_id TEXT NOT NULL, server TEXT NOT NULL, verifier TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL);
  `);
  const run = (sql: string) => db.prepare(sql);

  return {
    close: () => db.close(),
    addMcpServer: (s: McpServer) =>
      run("INSERT OR REPLACE INTO mcp_servers (name, url, oauth_json) VALUES (?, ?, ?)").run(
        s.name,
        s.url,
        s.oauth ? JSON.stringify(s.oauth) : null,
      ),
    listMcpServers: (): McpServer[] =>
      run("SELECT name, url, oauth_json FROM mcp_servers ORDER BY name")
        .all()
        .map((r) => ({
          name: r.name as string,
          url: r.url as string,
          oauth: r.oauth_json ? (JSON.parse(r.oauth_json as string) as OAuthConfig) : null,
        })),
    getWorkspace: (userId: string) =>
      run("SELECT directory FROM workspaces WHERE user_id = ?").get(userId)?.directory as string | undefined,
    saveWorkspace: (userId: string, directory: string) =>
      run("INSERT OR REPLACE INTO workspaces (user_id, directory) VALUES (?, ?)").run(userId, directory),
    saveState: (s: PendingState & { state: string }) =>
      run("INSERT INTO oauth_states (state, user_id, server, verifier) VALUES (?, ?, ?, ?)").run(
        s.state,
        s.userId,
        s.server,
        s.verifier,
      ),
    takeState: (state: string): PendingState | undefined => {
      const row = run("SELECT user_id, server, verifier FROM oauth_states WHERE state = ?").get(state);
      if (!row) return undefined;
      run("DELETE FROM oauth_states WHERE state = ?").run(state);
      return { userId: row.user_id as string, server: row.server as string, verifier: row.verifier as string };
    },
    getCredential: (userId: string, server: string) =>
      run("SELECT ciphertext FROM credentials WHERE user_id = ? AND server = ?").get(userId, server)?.ciphertext as
        | string
        | undefined,
    saveCredential: (userId: string, server: string, ciphertext: string) =>
      run("INSERT OR REPLACE INTO credentials (user_id, server, ciphertext) VALUES (?, ?, ?)").run(
        userId,
        server,
        ciphertext,
      ),
    saveSession: (sessionId: string, userId: string) =>
      run("INSERT INTO sessions (session_id, user_id) VALUES (?, ?)").run(sessionId, userId),
    sessionOwner: (sessionId: string) =>
      run("SELECT user_id FROM sessions WHERE session_id = ?").get(sessionId)?.user_id as string | undefined,
  };
}

export type Store = ReturnType<typeof openStore>;
