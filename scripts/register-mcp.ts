import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { openStore, type McpServer } from "../src/store.ts";

const file = process.argv[2];
if (!file) throw new Error("用法：pnpm register-mcp <servers.json>");
const servers = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")) as McpServer[];

const store = openStore(join(resolve(process.env.DATA_DIR ?? "./data"), "bv-agent.db"));
for (const s of servers) store.addMcpServer(s);
store.close();
console.log(`已登记 ${servers.length} 个 MCP Server`);
