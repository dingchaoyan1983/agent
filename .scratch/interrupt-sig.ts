import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost } from "../src/host.ts";
import { providers } from "../src/providers.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-int-sig-"));
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
const host: any = await createHost({ isolatedHome: join(dir, "home"), providers });
try {
  console.log(`INTERRUPT_SRC=${String(host.session.interrupt).slice(0, 400).replace(/\s+/g, " ")}`);
} finally {
  await host.close();
}
