import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openStore, type McpServer } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("用法：pnpm register-mcp <servers.json>");
const raw = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")) as unknown[];

const servers: McpServer[] = raw.map((item) => {
  const entry = item as {
    name: string;
    config?: McpServer["config"];
    url?: string;
  };
  const config = entry.config ?? { type: "remote" as const, url: entry.url ?? "" };
  if (config.type !== "remote") throw new Error(`${entry.name}: 只支持 remote MCP`);
  const oauth = (config as { oauth?: unknown }).oauth;
  if (oauth && typeof oauth === "object" && "client_secret" in oauth)
    throw new Error(`${entry.name}: 不接受 client_secret，密钥不能落盘`);
  return { name: entry.name, config };
});

const store = openStore(join(resolve(process.env.DATA_DIR ?? "./data"), "bv-agent.db"));
for (const server of servers) store.addMcpServer(server);
store.close();
console.log(`已登记 ${servers.length} 个 MCP Server`);
