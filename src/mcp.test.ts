import { describe, expect, it } from "vitest";
import { createFakeHost } from "../test/helpers/fake-host.ts";
import { createMcpAccess } from "./mcp.ts";

const server = (name = "a", url = "http://a") => ({
  name,
  config: { type: "remote" as const, url },
});

describe("createMcpAccess", () => {
  it("adds and connects every server without blocking", async () => {
    const fake = createFakeHost();
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [server()] },
      directoryOf: () => "/ws",
    });

    await mcp.prepare("alice", "/ws");

    expect(fake.log.mcpAdds).toEqual([
      { directory: "/ws", server: "a", config: { type: "remote", url: "http://a" } },
    ]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("keeps going when one server fails to connect", async () => {
    const fake = createFakeHost({ mcp: { a: "unavailable" } });
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [server("a"), server("b", "http://b")] },
      directoryOf: () => "/ws",
    });

    await expect(mcp.prepare("alice", "/ws")).resolves.toBeUndefined();
    expect(fake.log.connects.map((call: any) => call.server)).toEqual(["a", "b"]);
  });

  it("finds the integration and starts an OAuth attempt", async () => {
    const fake = createFakeHost({
      integrations: [
        {
          id: "mcp_1",
          name: "a",
          metadata: { source: "mcp" },
          methods: [{ id: "login", type: "oauth", label: "a" }],
          connections: [],
        },
      ],
    });
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [server()] },
      directoryOf: () => "/ws",
    });

    expect(await mcp.authorize("alice", "a")).toEqual({
      attemptID: "att_1",
      url: "http://auth/1",
      instructions: "",
      mode: "auto",
    });
    expect(fake.log.mcpAdds).toHaveLength(1);
  });

  it("reports runtime status and the credential-backed authorization", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: "a", status: "connected" }],
      integrations: [
        {
          id: "mcp_1",
          name: "a",
          metadata: { source: "mcp" },
          methods: [{ id: "login", type: "oauth", label: "a" }],
          connections: [{ type: "credential", status: { status: "connected" } }],
        },
      ],
    });
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [server()] },
      directoryOf: () => "/ws",
    });

    expect(await mcp.list("alice")).toEqual([
      { name: "a", url: "http://a", oauth: true, authorized: true, status: "connected" },
    ]);
  });
});
