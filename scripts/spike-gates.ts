import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSdk } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig, DISABLED_TOOLS } from "../src/workspace.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

const assert = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(`门禁失败：${msg}`);
  console.log(`通过：${msg}`);
};

const GLOBAL_MCP = ["gitlab", "jenkins", "playwright", "codegraph", "figma"];

const dir = await mkdtemp(join(tmpdir(), "bv-gate-"));
const model = { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! };
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
await mkdir(join(dir, ".agents", "skills", "gate-skill"), { recursive: true });
await writeFile(
  join(dir, ".agents", "skills", "gate-skill", "SKILL.md"),
  "---\nname: gate-skill\ndescription: 门禁测试用 skill\n---\n仅用于门禁。\n",
);

const logs: string[] = [];
const onLog = (entry: { message: string; attributes?: unknown }) =>
  logs.push(`${entry.message} ${JSON.stringify(entry.attributes ?? "")}`);
const isolatedHome = join(dir, "home");
const dbPath = join(dir, "sessions.db");
const options = { databasePath: dbPath, isolatedHome, providers, onLog };
const sdk = await createSdk(options);
const fake = await startFakeMcp();

const ask = async (sessionID: string, text: string) => {
  const reply: string[] = [];
  const pump = (async () => {
    for await (const raw of sdk.events.subscribe()) {
      const event = raw as unknown as { type: string; data?: { sessionID?: string; delta?: string } };
      if (event.data?.sessionID !== sessionID) continue;
      if (event.type === "session.text.delta") reply.push(event.data.delta!);
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  })();
  await sdk.sessions.prompt({ sessionID, text });
  await pump;
  return reply.join("");
};

try {
  const list = JSON.stringify(await sdk.mcp.list({ location: { directory: dir } }));
  for (const leaked of GLOBAL_MCP) {
    assert(!list.includes(leaked), `G0 mcp.list 未包含全局 MCP：${leaked}`);
  }

  await sdk.mcp.add({
    server: "oauth-fake",
    location: { directory: dir },
    config: { type: "remote", url: fake.url, headers: { Authorization: "Bearer t1" } },
  });
  await sdk.mcp.connect({ server: "oauth-fake", location: { directory: dir } });
  await new Promise((r) => setTimeout(r, 2000));
  assert(fake.seenAuthorization.includes("Bearer t1"), "G1 mcp.add headers 注入 Bearer token");

  await sdk.mcp.add({
    server: "oauth-fake",
    location: { directory: dir },
    config: { type: "remote", url: fake.url, headers: { Authorization: "Bearer t2" } },
  });
  assert(true, "G4 重复 mcp.add 不抛错");

  const session = await sdk.sessions.create({ location: { directory: dir }, title: "gate", model });
  const skillReply = await ask(session.id, "请列出你可用的 skill 名称。");
  assert(skillReply.includes("gate-skill"), "G3 Workspace 中的 Skill 可被模型识别");

  const captured = logs.join("\n");
  for (const leaked of GLOBAL_MCP) {
    assert(!captured.includes(leaked), `G0 prompt 期间日志未出现全局 MCP：${leaked}`);
  }

  const toolReply = await ask(session.id, "请列出你当前可以调用的所有工具名称，每行一个，不要做任何其他操作。");
  console.log("G2 模型回复（人工复核用）：\n" + toolReply);
  const mentioned = DISABLED_TOOLS.filter((t) => new RegExp(`(^|[^a-z_])${t}($|[^a-z_])`, "i").test(toolReply));
  assert(mentioned.length === 0, `G2 内置与高权限工具已禁用（回复中出现：${mentioned.join(",") || "无"}）`);

  await sdk.close();
  const restarted = await createSdk(options);
  try {
    await restarted.sessions.prompt({ sessionID: session.id, text: "ping" });
    assert(true, "G5 重启后同一 database 下的会话仍可 prompt");
  } finally {
    await restarted.close();
  }
} finally {
  await fake.close();
}
