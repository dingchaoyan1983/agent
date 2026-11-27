import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createSdk as createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-plugin-"));
const config = buildWorkspaceConfig([]);
config.plugins = [resolve(".scratch/hello-plugin")];
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(config));
await mkdir(join(dir, ".agents", "skills"), { recursive: true });

const host = await createHost({ isolatedHome: join(dir, "home"), providers });
try {
  const session = await host.sessions.create({
    location: { directory: dir },
    title: "plugin",
    model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  });
  const toolEvents: string[] = [];
  const text: string[] = [];
  const pump = (async () => {
    for await (const event of host.events.subscribe()) {
      if (!JSON.stringify(event).includes(session.id)) continue;
      if (event.type.startsWith("session.tool.")) toolEvents.push(`${event.type} ${JSON.stringify(event.data).slice(0, 300)}`);
      if (event.type === "session.text.delta") text.push((event.data as any).delta);
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  })();
  await host.sessions.prompt({
    sessionID: session.id,
    text: process.env.PROMPT ?? "请调用 hello_bv 工具，name 参数为 BV。拿到结果后，只回复工具返回的那句话。",
  });
  await Promise.race([pump, new Promise((r) => setTimeout(r, 90000))]);
  console.log(`TOOL_EVENTS_BEGIN\n${toolEvents.join("\n")}\nTOOL_EVENTS_END`);
  console.log(`REPLY=${JSON.stringify(text.join(""))}`);
} finally {
  await host.close();
}
