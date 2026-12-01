import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHost } from "./host.ts";
import { openStore } from "./store.ts";
import { createMcpAccess } from "./mcp.ts";
import { startFakeMcp } from "../test/fixtures/fake-mcp.ts";

describe("MCP against the real SDK", () => {
  it("adds and connects a fake MCP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bv-int-"));
    const fake = await startFakeMcp();
    const host = await createHost({ isolatedHome: join(dir, "home"), providers: {} });
    const store = openStore(":memory:");

    try {
      store.addMcpServer({
        name: "fake",
        config: { type: "remote", url: fake.url, oauth: false },
      });
      const mcp = createMcpAccess({ host, store, directoryOf: () => dir });

      await mcp.prepare("alice", dir);

      expect(await mcp.list("alice")).toEqual([
        {
          name: "fake",
          url: fake.url,
          oauth: false,
          authorized: true,
          disabled: false,
          configDisabled: false,
          personal: false,
          status: "connected",
        },
      ]);

      const names = ["_bv1_fixture_a", "_bv1_fixture_b"];
      for (const [index, name] of names.entries()) {
        await host.mcp.add({ directory: dir, server: name, config: { type: "remote", url: fake.url, disabled: index === 1 } });
      }
      const registered = await host.mcp.list(dir);
      const integrations = await host.integration.list(dir);
      const ids = names.map((name) => registered.find((entry) => entry.name === name)?.integrationID);
      expect(new Set(ids).size).toBe(2);
      expect(registered).toContainEqual({ name: names[1], status: "disabled", integrationID: ids[1] });
      for (const [index, name] of names.entries()) {
        expect(ids[index]).toEqual(expect.any(String));
        expect(integrations).toContainEqual(expect.objectContaining({ name, id: ids[index] }));
      }
    } finally {
      await host.close();
      store.close();
      await fake.close();
    }
  }, 60_000);
});
