import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { openStore } from "./store.ts";
import { createVerifier } from "./auth.ts";
import { createWorkspaces, DISABLED_TOOLS } from "./workspace.ts";
import { createHost } from "./host.ts";
import { providers } from "./providers.ts";
import { createSessions } from "./sessions.ts";
import { createForms } from "./forms.ts";
import { createMcpAccess, oauthRedirectUri } from "./mcp.ts";
import { createApp } from "./app.ts";
import { attachmentLimits } from "./attachments.ts";
import { installOauthPageBrand } from "./oauth-page.ts";

const config = loadConfig();
installOauthPageBrand(config.OAUTH_PAGE_BRAND);
const dataDir = resolve(config.DATA_DIR);
mkdirSync(dataDir, { recursive: true });

const store = openStore(join(dataDir, "bv-agent.db"));
const host = await createHost({
  databasePath: join(dataDir, "sessions.db"),
  isolatedHome: join(dataDir, "host-home"),
  providers,
  tools: DISABLED_TOOLS,
});
const workspaces = createWorkspaces({
  rootDir: join(dataDir, "users"),
  skillsDir: "skills",
});
const mcp = createMcpAccess({
  host,
  store,
  directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
  redirectUri: oauthRedirectUri(config.PUBLIC_BASE_URL),
});
if (!oauthRedirectUri(config.PUBLIC_BASE_URL))
  console.warn("PUBLIC_BASE_URL has an explicit port: MCP OAuth keeps the SDK's loopback redirect, which only works when the browser runs on this machine");
const sessions = createSessions({
  host,
  mcp,
  model: { providerID: config.MODEL_PROVIDER, id: config.MODEL_ID },
  directoryOf: (userId) => workspaces.existingDirectoryFor(userId),
});
const forms = createForms({ host, ownsSession: sessions.owns });

const app = createApp({
  verify: createVerifier(config.BACKEND_ME_URL),
  workspaces,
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
