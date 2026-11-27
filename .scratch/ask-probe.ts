import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSdk as createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-ask-"));
const enableQuestion = process.argv[2] === "enable-question";
const config = buildWorkspaceConfig([]);
if (enableQuestion) delete config.tools.question;
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(config));
await mkdir(join(dir, ".agents", "skills"), { recursive: true });

const host = await createHost({ isolatedHome: join(dir, "home"), providers });
try {
  const session = await host.sessions.create({
    location: { directory: dir },
    title: "ask",
    model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  });
  const sessionTypes: string[] = [];
  const payloads: string[] = [];
  const text: string[] = [];
  const pump = (async () => {
    for await (const event of host.events.subscribe()) {
      const json = JSON.stringify(event);
      if (json.includes(session.id)) {
        sessionTypes.push(event.type);
        if (event.type === "form.created") payloads.push(json.slice(0, 900));
        if (event.type === "session.text.delta") text.push((event.data as any).delta);
        if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
      }
    }
  })();
  const sent = host.sessions.prompt({
    sessionID: session.id,
    text: "请使用 question 工具向我提问：我要你创建的文件名是什么？在我回答之前不要做其他事情。",
  });
  const outcome = await Promise.race([
    pump.then(() => "terminal-event"),
    new Promise((r) => setTimeout(() => r("timeout-60s"), 60000)),
  ]);
  await sent.catch((err) => console.log(`PROMPT_ERR ${String(err?.message ?? err).slice(0, 160)}`));
  console.log(`OUTCOME=${outcome}`);
  console.log(`SESSION_EVENTS=${JSON.stringify([...new Set(sessionTypes)])}`);
  console.log(`FORM_PAYLOAD=${payloads[0] ?? "none"}`);
  console.log(`REPLY_BEGIN\n${text.join("")}\nREPLY_END`);
} finally {
  await host.close();
}
