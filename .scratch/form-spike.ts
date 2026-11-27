import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSdk as createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-form-"));
const config = buildWorkspaceConfig([]);
delete config.tools.question;
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(config));
await mkdir(join(dir, ".agents", "skills"), { recursive: true });

const host: any = await createHost({ isolatedHome: join(dir, "home"), providers });
try {
  console.log(`REPLY_SRC=${String(host.session.form.reply).slice(0, 300).replace(/\s+/g, " ")}`);
  console.log(`CANCEL_SRC=${String(host.session.form.cancel).slice(0, 300).replace(/\s+/g, " ")}`);

  const session = await host.sessions.create({
    location: { directory: dir },
    title: "form",
    model: { providerID: process.env.MODEL_PROVIDER!, id: process.env.MODEL_ID! },
  });

  let form: any = null;
  const text: string[] = [];
  const types: string[] = [];
  let replyResult: string = "not-called";
  const pump = (async () => {
    for await (const event of host.events.subscribe()) {
      const json = JSON.stringify(event);
      if (!json.includes(session.id)) continue;
      types.push(event.type);
      if (event.type === "form.created" && !form) {
        form = (event.data as any).form;
        console.log(`FORM_ID=${form.id} FORM_SESSION=${form.sessionID} FIELDS=${form.fields.map((f: any) => f.key).join(",")}`);
        try {
          const out = await host.session.form.reply({
            sessionID: session.id,
            formID: form.id,
            answer: { [form.fields[0].key]: "README.md" },
          });
          replyResult = `ok ${JSON.stringify(out).slice(0, 200)}`;
        } catch (err: any) {
          replyResult = `error ${String(err?.message ?? err).slice(0, 300)}`;
        }
      }
      if (event.type === "session.text.delta") text.push((event.data as any).delta);
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") break;
    }
  })();

  const sent = host.sessions.prompt({
    sessionID: session.id,
    text: "请使用 question 工具向我提问文件名，选项是 README.md 或 notes.txt。拿到我的回答后，只回复一句话：你选择的文件名是 <文件名>。",
  });
  const outcome = await Promise.race([
    pump.then(() => "terminal-event"),
    new Promise((r) => setTimeout(() => r("timeout-90s"), 90000)),
  ]);
  await sent.catch((err: any) => console.log(`PROMPT_ERR ${String(err?.message ?? err).slice(0, 200)}`));
  console.log(`REPLY_RESULT=${replyResult}`);
  console.log(`OUTCOME=${outcome}`);
  console.log(`TYPES=${JSON.stringify([...new Set(types)])}`);
  console.log(`REPLY_TEXT_BEGIN\n${text.join("")}\nREPLY_TEXT_END`);
} finally {
  await host.close();
}
