import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { createSdk as createHost } from "../src/host.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

const dir = await mkdtemp(join(tmpdir(), "bv-mcpfail-"));
await writeFile(join(dir, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));
await mkdir(join(dir, ".agents", "skills"), { recursive: true });

const unauthorized = createServer((req, res) => {
  req.resume();
  res.writeHead(401, { "content-type": "application/json", "www-authenticate": 'Bearer realm="mcp"' }).end("{}");
});
await new Promise<void>((r) => unauthorized.listen(0, "127.0.0.1", r));
const unauthorizedUrl = `http://127.0.0.1:${(unauthorized.address() as AddressInfo).port}/mcp`;
const good = await startFakeMcp();

const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
const cases: [string, string][] = [
  ["closed-port", "http://127.0.0.1:1/mcp"],
  ["unauthorized", unauthorizedUrl],
  ["good", good.url],
];
const status = async (name: string) => {
  const list: any = await host.mcp.list({ location: { directory: dir } });
  return JSON.stringify(list.data.find((s: any) => s.id === name || s.name === name || s.server === name)?.status ?? "NOT_IN_LIST");
};

try {
  for (const [name, url] of cases) {
    const t0 = Date.now();
    await host.mcp.add({
      server: name,
      location: { directory: dir },
      config: { type: "remote", url, headers: { Authorization: "Bearer x" } },
    });
    let connectOutcome = "returned";
    try {
      await host.mcp.connect({ server: name, location: { directory: dir } });
    } catch (err: any) {
      connectOutcome = `THREW ${err?.name ?? err?.constructor?.name}: ${String(err?.message ?? err).slice(0, 120)}`;
    }
    const ms = Date.now() - t0;
    const immediately = await status(name);
    await new Promise((r) => setTimeout(r, 3000));
    const later = await status(name);
    console.log(`CASE ${name}: connect ${connectOutcome} after ${ms}ms | status right after=${immediately} | after 3s=${later}`);
  }
  const raw: any = await host.mcp.list({ location: { directory: dir } });
  console.log("LIST_SHAPE " + JSON.stringify(raw.data[0]).slice(0, 300));
} finally {
  await host.close();
  unauthorized.close();
  await good.close();
}
