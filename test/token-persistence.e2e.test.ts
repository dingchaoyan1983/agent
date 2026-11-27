import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { adaptSdk, createSdk } from "../src/host.ts";
import { buildWorkspaceConfig } from "../src/workspace.ts";
import { startFakeMcp } from "./fixtures/fake-mcp.ts";

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

const encodings = (text: string) => [
  Buffer.from(text, "utf8"),
  Buffer.from(text, "utf16le"),
  Buffer.from(Buffer.from(text).toString("base64")),
];

const filesContaining = async (root: string, text: string) => {
  const needles = encodings(text);
  const hits: string[] = [];
  for await (const path of walk(root)) {
    const content = await readFile(path);
    if (needles.some((needle) => content.includes(needle))) hits.push(path.replace(root, "<root>"));
  }
  return hits;
};

describe.skipIf(process.env.E2E !== "1")("MCP Bearer token persistence", () => {
  it("keeps the token out of the data directory, the list response and the event stream", async () => {
    const token = "SENTINEL-" + randomBytes(12).toString("hex");
    const control = "CONTROL-" + randomBytes(8).toString("hex");
    const root = await mkdtemp(join(tmpdir(), "bv-token-"));
    const workspace = join(root, "workspace");
    await mkdir(join(workspace, ".agents", "skills"), { recursive: true });
    await writeFile(join(workspace, "opencode.jsonc"), JSON.stringify(buildWorkspaceConfig([])));

    const fake = await startFakeMcp();
    try {
      const sdk = await createSdk({
        databasePath: join(root, "sessions.db"),
        isolatedHome: join(root, "home"),
        providers: {},
      });
      const host = adaptSdk(sdk);
      const events: string[] = [];
      const pump = (async () => {
        for await (const event of sdk.events.subscribe()) events.push(JSON.stringify(event));
      })().catch(() => {});

      let listResponse = "";
      let tokenDuringRun: string[] = [];
      let controlDuringRun: string[] = [];
      try {
        // A session title the SDK is known to persist: proves the scans below can see plaintext in the data directory.
        await host.sessions.create({ directory: workspace, title: control, model: { providerID: "x", id: "y" } });
        const outcome = await host.mcp.connect({ directory: workspace, server: "oauth-fake", url: fake.url, token });
        expect(outcome).toBe("connected");
        listResponse = JSON.stringify(await sdk.mcp.list({ location: { directory: workspace } }));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        tokenDuringRun = await filesContaining(root, token);
        controlDuringRun = await filesContaining(root, control);
      } finally {
        await sdk.close();
      }
      await pump;

      expect(fake.seenAuthorization.some((header) => header.includes(token))).toBe(true);
      expect(listResponse).not.toContain(token);
      expect(events.length).toBeGreaterThan(0);
      expect(events.some((event) => event.includes(token))).toBe(false);
      expect(controlDuringRun.length).toBeGreaterThan(0);
      expect(tokenDuringRun).toEqual([]);
      expect(await filesContaining(root, token)).toEqual([]);
      expect((await filesContaining(root, control)).length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  }, 120_000);
});
