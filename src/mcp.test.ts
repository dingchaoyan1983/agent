import { describe, expect, it, vi } from "vitest";
import { createFakeHost } from "../test/helpers/fake-host.ts";
import { createMcpAccess, oauthRedirectUri, type McpAccess } from "./mcp.ts";
import type { IntegrationSummary } from "./host.ts";
import type { McpServer } from "./store.ts";

const server = (name = "a", url = "http://a"): McpServer => ({
  name,
  config: { type: "remote", url },
});

type StoreStub = Parameters<typeof createMcpAccess>[0]["store"];

const storeStub = (over: Partial<StoreStub> = {}): StoreStub => ({
  listMcpServers: () => [],
  addMcpServer: () => {},
  removeMcpServer: () => {},
  listUserMcpServers: () => [],
  addUserMcpServer: () => {},
  removeUserMcpServer: () => {},
  setMcpDisabled: () => {},
  listMcpDisabled: () => new Set<string>(),
  ...over,
});

const make = (fake: ReturnType<typeof createFakeHost>, store: StoreStub): McpAccess =>
  createMcpAccess({ host: fake.host, store, directoryOf: () => "/ws" });

describe("createMcpAccess", () => {
  it("adds and connects every server without blocking", async () => {
    const fake = createFakeHost();
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    await mcp.prepare("alice", "/ws");

    expect(fake.log.mcpAdds).toEqual([
      { directory: "/ws", server: "a", config: { type: "remote", url: "http://a" } },
    ]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("keeps going when one server fails to connect", async () => {
    const fake = createFakeHost({ mcp: { a: "unavailable" } });
    const mcp = make(fake, storeStub({ listMcpServers: () => [server("a"), server("b", "http://b")] }));

    await expect(mcp.prepare("alice", "/ws")).resolves.toBeUndefined();
    expect(fake.log.connects.map((call: any) => call.server)).toEqual(["a", "b"]);
  });

  it("disconnects a server disabled by this user and skips it on prepare", async () => {
    const fake = createFakeHost();
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => [server()],
        listMcpDisabled: () => new Set(["a"]),
      }),
    );

    await mcp.prepare("alice", "/ws");

    expect(fake.log.mcpAdds).toEqual([]);
    expect(fake.log.connects).toEqual([]);
    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("disconnects runtime servers that are no longer visible to this user", async () => {
    const fake = createFakeHost({
      mcpList: [
        { name: "a", status: "connected" },
        { name: "gone", status: "connected" },
        { name: "gone-already", status: "disabled" },
      ],
    });
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    await mcp.prepare("alice", "/ws");

    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "gone" }]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("merges a personal MCP over the global one", async () => {
    const fake = createFakeHost();
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => [server("a", "http://global")],
        listUserMcpServers: () => [server("a", "http://personal"), server("mine", "http://mine")],
      }),
    );

    const list = await mcp.list("alice");
    expect(list.find((entry) => entry.name === "a")).toMatchObject({
      url: "http://personal",
      personal: true,
    });
    expect(list.find((entry) => entry.name === "mine")).toMatchObject({ personal: true });
  });

  it("reports disabled and toggles it per user", async () => {
    const calls: { userId: string; name: string; disabled: boolean }[] = [];
    const fake = createFakeHost();
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => [server()],
        setMcpDisabled: (userId: string, name: string, disabled: boolean) => {
          calls.push({ userId, name, disabled });
        },
        listMcpDisabled: (userId: string) => new Set(userId === "alice" ? ["a"] : []),
      }),
    );

    expect((await mcp.list("alice"))[0]).toMatchObject({ disabled: true });
    expect((await mcp.list("bob"))[0]).toMatchObject({ disabled: false });

    await mcp.setDisabled("alice", "a", false);
    expect(calls).toEqual([{ userId: "alice", name: "a", disabled: false }]);
    expect(fake.log.mcpAdds).toHaveLength(1);

    await mcp.setDisabled("alice", "a", true);
    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("adds a personal MCP and rejects duplicates and invalid input", async () => {
    const fake = createFakeHost();
    const added: unknown[] = [];
    let existing: McpServer[] = [];
    const mcp = make(
      fake,
      storeStub({
        listUserMcpServers: () => existing,
        addUserMcpServer: (userId: string, value: unknown) => {
          added.push({ userId, value });
        },
      }),
    );

    expect(await mcp.add("alice", { name: "Bad Name", url: "http://a", oauth: true })).toBe("invalid");
    expect(await mcp.add("alice", { name: "mine", url: "ftp://a", oauth: true })).toBe("invalid");
    expect(await mcp.add("alice", { name: "mine", url: "http://a", oauth: true })).toBe("ok");
    expect(added).toHaveLength(1);
    expect(fake.log.mcpAdds).toHaveLength(1);
    expect(fake.log.connects).toHaveLength(1);

    existing = [server("mine")];
    expect(await mcp.add("alice", { name: "mine", url: "http://a", oauth: true })).toBe("exists");
    expect(added).toHaveLength(1);
  });

  it("stores auth_server_metadata_url in the oauth config and rejects bad combinations", async () => {
    const fake = createFakeHost();
    const added: unknown[] = [];
    const mcp = make(
      fake,
      storeStub({
        addUserMcpServer: (_userId: string, value: unknown) => {
          added.push(value);
        },
      }),
    );
    const base = { name: "mine", url: "http://a", oauth: true };

    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "ftp://m" })).toBe("invalid");
    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "not a url" })).toBe("invalid");
    expect(await mcp.add("alice", { ...base, oauth: false, auth_server_metadata_url: "http://m" })).toBe("invalid");
    expect(added).toEqual([]);

    expect(await mcp.add("alice", { ...base, auth_server_metadata_url: "http://m/.well-known/x" })).toBe("ok");
    const config = { type: "remote", url: "http://a", oauth: { auth_server_metadata_url: "http://m/.well-known/x" } };
    expect(added).toEqual([{ name: "mine", config }]);
    expect(fake.log.mcpAdds).toEqual([{ directory: "/ws", server: "mine", config }]);
  });

  it("adds and removes a global MCP in the store only", async () => {
    const fake = createFakeHost();
    const stored: McpServer[] = [];
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => stored,
        addMcpServer: (value: McpServer) => {
          stored.push(value);
        },
        removeMcpServer: (name: string) => {
          stored.splice(stored.findIndex((entry) => entry.name === name), 1);
        },
      }),
    );
    const base = { name: "shared", url: "http://s", oauth: true };

    expect(await mcp.addGlobal({ ...base, name: "Bad Name" })).toBe("invalid");
    expect(await mcp.addGlobal({ ...base, url: "ftp://s" })).toBe("invalid");
    expect(await mcp.addGlobal({ ...base, oauth: false, auth_server_metadata_url: "http://m" })).toBe("invalid");
    expect(stored).toEqual([]);

    expect(await mcp.addGlobal({ ...base, auth_server_metadata_url: "http://m/x" })).toBe("ok");
    expect(stored).toEqual([
      { name: "shared", config: { type: "remote", url: "http://s", oauth: { auth_server_metadata_url: "http://m/x" } } },
    ]);
    expect(await mcp.addGlobal(base)).toBe("exists");

    expect(mcp.removeGlobal("missing")).toBe(false);
    expect(mcp.removeGlobal("shared")).toBe(true);
    expect(stored).toEqual([]);

    expect(fake.log.mcpAdds).toEqual([]);
    expect(fake.log.disconnects).toEqual([]);
  });

  it("removes only a personal MCP", async () => {
    const fake = createFakeHost();
    const removed: unknown[] = [];
    const mcp = make(
      fake,
      storeStub({
        listUserMcpServers: () => [server("mine", "http://mine")],
        removeUserMcpServer: (userId: string, name: string) => {
          removed.push({ userId, name });
        },
      }),
    );

    expect(await mcp.remove("alice", "global")).toBe(false);
    expect(await mcp.remove("alice", "mine")).toBe(true);
    expect(removed).toEqual([{ userId: "alice", name: "mine" }]);
    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "mine" }]);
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
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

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
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    expect(await mcp.list("alice")).toEqual([
      {
        name: "a",
        url: "http://a",
        oauth: true,
        authorized: true,
        disabled: false,
        configDisabled: false,
        personal: false,
        status: "connected",
      },
    ]);
  });

  it("is not authorized when a stored credential is rejected by the MCP server", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: "a", status: "needs_auth" }],
      integrations: [
        {
          id: "mcp_1",
          name: "a",
          metadata: { source: "mcp" },
          methods: [{ id: "login", type: "oauth", label: "a" }],
          connections: [{ type: "credential" }],
        },
      ],
    });
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    expect(await mcp.list("alice")).toMatchObject([{ name: "a", authorized: false, status: "needs_auth" }]);
  });

  describe("OAuth callback", () => {
    it("only builds a redirect_uri from a public URL without an explicit port", () => {
      expect(oauthRedirectUri("https://gw.example.com/api/agent")).toBe("https://gw.example.com/api/agent/mcp/oauth/callback");
      expect(oauthRedirectUri("https://gw.example.com/api/agent/")).toBe("https://gw.example.com/api/agent/mcp/oauth/callback");
      expect(oauthRedirectUri("http://localhost:4400")).toBeUndefined();
      expect(oauthRedirectUri("not a url")).toBeUndefined();
    });

    const REDIRECT = "https://gw.example.com/api/agent/mcp/oauth/callback";
    const integration: IntegrationSummary = {
      id: "mcp_1",
      name: "a",
      metadata: { source: "mcp" },
      methods: [{ id: "login", type: "oauth", label: "a" }],
      connections: [],
    };
    const withRedirect = (fake: ReturnType<typeof createFakeHost>, servers: McpServer[] = [server()]) =>
      createMcpAccess({
        host: fake.host,
        store: storeStub({ listMcpServers: () => servers }),
        directoryOf: () => "/ws",
        redirectUri: REDIRECT,
      });

    it("injects the public redirect_uri into every oauth server, keeping an explicit one", async () => {
      const fake = createFakeHost();
      const mcp = withRedirect(fake, [
        { name: "a", config: { type: "remote", url: "http://a", oauth: { auth_server_metadata_url: "http://meta" } } },
        { name: "b", config: { type: "remote", url: "http://b", oauth: { redirect_uri: "https://own/cb" } } },
        { name: "c", config: { type: "remote", url: "http://c", oauth: false } },
      ]);

      await mcp.prepare("alice", "/ws");

      expect(fake.log.mcpAdds.map((add: any) => add.config.oauth)).toEqual([
        { redirect_uri: REDIRECT, auth_server_metadata_url: "http://meta" },
        { redirect_uri: "https://own/cb" },
        false,
      ]);
    });

    it("completes the attempt with the full callback URL, once", async () => {
      const fake = createFakeHost({ integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
      const mcp = withRedirect(fake);
      await mcp.authorize("alice", "a");
      const query = "?code=c1&state=s1";
      const callback = `${REDIRECT}${query}`;

      expect(await mcp.authorizeCallback(query)).toBe(true);
      expect(fake.log.oauthCompletes).toEqual([
        { directory: "/ws", integrationID: "mcp_1", attemptID: "att_1", code: callback },
      ]);
      expect(await mcp.authorizeCallback(query)).toBe(false);
      expect(fake.log.oauthCompletes).toHaveLength(1);
    });

    it("ignores a callback whose state is unknown", async () => {
      const fake = createFakeHost({ integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
      const mcp = withRedirect(fake);
      await mcp.authorize("alice", "a");

      expect(await mcp.authorizeCallback("?code=c1&state=other")).toBe(false);
      expect(await mcp.authorizeCallback("?code=c1")).toBe(false);
      expect(fake.log.oauthCompletes).toEqual([]);
    });

    it("drops an attempt that was not finished in time", async () => {
      vi.useFakeTimers();
      try {
        const fake = createFakeHost({ integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
        const mcp = withRedirect(fake);
        await mcp.authorize("alice", "a");

        vi.advanceTimersByTime(11 * 60_000);

        expect(await mcp.authorizeCallback("?code=c1&state=s1")).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
