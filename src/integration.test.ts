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
    } finally {
      await host.close();
      store.close();
      await fake.close();
    }
  }, 60_000);
});
