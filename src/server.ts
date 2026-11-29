import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { openStore } from "./store.ts";
import { createVerifier } from "./auth.ts";
import { createWorkspaces, DISABLED_TOOLS } from "./workspace.ts";
import { createOAuth } from "./oauth.ts";
import { createHost } from "./host.ts";
import { providers } from "./providers.ts";
import { createSessions } from "./sessions.ts";
import { createForms } from "./forms.ts";
import { createMcpAccess } from "./mcp.ts";
import { createApp } from "./app.ts";
import { attachmentLimits } from "./attachments.ts";

const config = loadConfig();
const dataDir = resolve(config.DATA_DIR);
mkdirSync(dataDir, { recursive: true });

const store = openStore(join(dataDir, "bv-agent.db"));
const host = await createHost({
  databasePath: join(dataDir, "sessions.db"),
  isolatedHome: join(dataDir, "host-home"),
  providers,
  tools: DISABLED_TOOLS,
});
const oauth = createOAuth({
  store,
  key: Buffer.from(config.TOKEN_KEY, "hex"),
  redirectUri: `${config.PUBLIC_BASE_URL}/oauth/callback`,
});
const workspaces = createWorkspaces({
  store,
  rootDir: join(dataDir, "users"),
  skillsDir: "skills",
});
const forms = createForms({ host });
const mcp = createMcpAccess({
  host,
  store,
  oauth,
  directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
});
const sessions = createSessions({
  host,
  mcp,
  forms,
  model: { providerID: config.MODEL_PROVIDER, id: config.MODEL_ID },
  directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
});

const app = createApp({
  verify: createVerifier(config.BACKEND_ME_URL),
  workspaces,
  oauth,
  mcp,
  sessions,
  forms,
  limits: attachmentLimits(config),
});
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`bv-agent listening on http://${config.HOST}:${config.PORT}`);
});

const shutdown = async () => {
  server.close();
  await host.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
