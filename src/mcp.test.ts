import { describe, expect, it, vi } from "vitest";
import { createFakeHost } from "../test/helpers/fake-host.ts";
import { createMcpAccess, oauthRedirectUri, type McpAccess } from "./mcp.ts";
import type { IntegrationSummary } from "./host.ts";
import type { McpServer } from "./store.ts";

const server = (name = "a", url = "http://a"): McpServer => ({
  name,
  config: { type: "remote", url },
});
const plainServer = (name = "a", url = "http://a"): McpServer => ({
  name,
  config: { type: "remote", url, oauth: false },
});
const aliceGlobalName = "_bv1_d183b56ed16d4a5ddb82080d";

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
  it("keeps public names stable while scoping SDK registration names", async () => {
    const shared = server("test", "https://mcp.example.test");
    const personalUsers = new Set<string>();
    const fake = createFakeHost();
    const add = vi.spyOn(fake.host.mcp, "add");
    const directoryOf = (userId: string) => `/ws/${userId}`;
    const mcp = createMcpAccess({
      host: fake.host,
      directoryOf,
      store: storeStub({
        listMcpServers: () => [shared],
        listUserMcpServers: (userId) => personalUsers.has(userId) ? [shared] : [],
        removeUserMcpServer: (userId) => { personalUsers.delete(userId); },
      }),
    });
    await mcp.prepare("alice", directoryOf("alice"));
    await mcp.prepare("bob", directoryOf("bob"));
    personalUsers.add("alice");
    personalUsers.add("bob");
    await mcp.prepare("alice", directoryOf("alice"));
    await mcp.prepare("bob", directoryOf("bob"));
    await mcp.remove("alice", "test");
    await mcp.prepare("alice", directoryOf("alice"));

    const names = add.mock.calls.map(([input]) => input.server);
    expect(names).toHaveLength(5);
    expect(new Set(names.slice(0, 4)).size).toBe(4);
    expect(names[4]).toBe(names[0]);
    expect(await mcp.list("alice")).toMatchObject([{ name: "test", personal: false }]);
    expect(await mcp.list("bob")).toMatchObject([{ name: "test", personal: true }]);
  });

  it("leaves only the personal registration connected when an add overlaps Run preparation", async () => {
    const fake = createFakeHost();
    let signalGlobal!: () => void;
    let finishGlobal!: () => void;
    const addingGlobal = new Promise<void>((resolve) => { signalGlobal = resolve; });
    const releaseGlobal = new Promise<void>((resolve) => { finishGlobal = resolve; });
    const connected = new Set<string>();
    vi.spyOn(fake.host.mcp, "add").mockImplementation(async ({ server }) => {
      if (server !== aliceGlobalName) return;
      signalGlobal();
      await releaseGlobal;
    });
    vi.spyOn(fake.host.mcp, "connect").mockImplementation(async ({ server }) => {
      connected.add(server);
      return "connected";
    });
    vi.spyOn(fake.host.mcp, "list").mockImplementation(async () =>
      [...connected].map((name) => ({ name, status: "connected" })));
    vi.spyOn(fake.host.mcp, "disconnect").mockImplementation(async ({ server }) => { connected.delete(server); });
    const personal: McpServer[] = [];
    const mcp = make(fake, storeStub({
      listMcpServers: () => [server()],
      listUserMcpServers: () => personal,
      addUserMcpServer: (_userId, value) => personal.push(value),
    }));

    const preparing = mcp.prepare("alice", "/ws");
    await addingGlobal;
    const adding = mcp.add("alice", { name: "a", url: "http://a", oauth: true });
    await Promise.resolve();
    finishGlobal();
    await Promise.all([preparing, adding]);

    expect(connected).not.toContain(aliceGlobalName);
    expect(connected.size).toBe(1);
  });

  it("keeps the existing configuration when the global registration cannot be disconnected", async () => {
    const fake = createFakeHost({ mcpList: [{ name: aliceGlobalName, status: "connected" }] });
    vi.spyOn(fake.host.mcp, "disconnect").mockRejectedValue(new Error("SDK unavailable"));
    const save = vi.fn();
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()], addUserMcpServer: save }));

    await expect(mcp.add("alice", { name: "a", url: "http://a", oauth: true })).rejects.toThrow("SDK unavailable");
    expect(save).not.toHaveBeenCalled();
    expect(fake.log.mcpAdds).toEqual([]);
  });

  it("adds and connects every server without blocking", async () => {
    const fake = createFakeHost();
    const mcp = make(fake, storeStub({ listMcpServers: () => [plainServer()] }));

    await mcp.prepare("alice", "/ws");

    expect(fake.log.mcpAdds).toEqual([
      { directory: "/ws", server: "a", config: { type: "remote", url: "http://a", oauth: false } },
    ]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it("keeps going when one server fails to connect", async () => {
    const fake = createFakeHost({ mcp: { a: "unavailable" } });
    const mcp = make(fake, storeStub({ listMcpServers: () => [plainServer("a"), plainServer("b", "http://b")] }));

    await expect(mcp.prepare("alice", "/ws")).resolves.toBeUndefined();
    expect(fake.log.connects.map((call: any) => call.server)).toEqual(["a", "b"]);
  });

  it("disconnects a server disabled by this user and skips it on prepare", async () => {
    const fake = createFakeHost({ mcpList: [{ name: "a", status: "connected" }] });
    const mcp = make(
      fake,
      storeStub({
        listMcpServers: () => [plainServer()],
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
    const mcp = make(fake, storeStub({ listMcpServers: () => [plainServer()] }));

    await mcp.prepare("alice", "/ws");

    expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: "gone" }]);
    expect(fake.log.connects).toEqual([{ directory: "/ws", server: "a" }]);
  });

  it.each(["list", "disconnect"] as const)("does not prepare a Run when MCP cleanup cannot %s", async (operation) => {
    const fake = createFakeHost({ mcpList: [{ name: "obsolete", status: "connected" }] });
    vi.spyOn(fake.host.mcp, operation).mockRejectedValue(new Error("SDK unavailable"));
    const mcp = make(fake, storeStub({ listMcpServers: () => [plainServer()] }));

    await expect(mcp.prepare("alice", "/ws")).rejects.toThrow("SDK unavailable");
    expect(fake.log.mcpAdds).toEqual([]);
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
        listMcpServers: () => [plainServer()],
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
    const existing: McpServer[] = [];
    const mcp = make(
      fake,
      storeStub({
        listUserMcpServers: () => existing,
        addUserMcpServer: (userId, value) => {
          added.push({ userId, value });
          existing.push(value);
        },
      }),
    );

    expect(await mcp.add("alice", { name: "Bad Name", url: "http://a", oauth: true })).toBe("invalid");
    expect(await mcp.add("alice", { name: "mine", url: "ftp://a", oauth: true })).toBe("invalid");
    expect(await mcp.add("alice", { name: "mine", url: "http://a", oauth: true })).toBe("ok");
    expect(added).toHaveLength(1);
    expect(fake.log.mcpAdds).toHaveLength(1);
    expect(fake.log.connects).toHaveLength(1);

    expect(await mcp.add("alice", { name: "mine", url: "http://a", oauth: true })).toBe("exists");
    expect(added).toHaveLength(1);
  });

  it("stores auth_server_metadata_url in the oauth config and rejects bad combinations", async () => {
    const fake = createFakeHost();
    const added: McpServer[] = [];
    const mcp = make(
      fake,
      storeStub({
        listUserMcpServers: () => added,
        addUserMcpServer: (_userId, value) => {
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
    expect(fake.log.mcpAdds).toEqual([{ directory: "/ws", server: "_bv1_0e846b3fa5199f93e63d0aa2", config }]);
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
        listUserMcpServers: () => [plainServer("mine", "http://mine")],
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

  it("uses the registered integration ID for every OAuth operation", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: aliceGlobalName, status: "needs_auth", integrationID: "mcp_1" }],
      integrations: [
        {
          id: "mcp_1",
          name: "SDK OAuth label",
          metadata: { source: "mcp" },
          methods: [{ id: "login", type: "oauth", label: "a" }],
          connections: [],
        },
      ],
    });
    const start = vi.spyOn(fake.host.integration, "oauthConnect");
    const status = vi.spyOn(fake.host.integration, "oauthStatus");
    const cancel = vi.spyOn(fake.host.integration, "oauthCancel");
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    expect(await mcp.authorize("alice", "a")).toEqual({
      attemptID: "att_1",
      url: "http://auth/1",
      instructions: "",
      mode: "auto",
    });
    expect(fake.log.mcpAdds).toHaveLength(1);
    expect(start).toHaveBeenCalledWith({ directory: "/ws", integrationID: "mcp_1", methodID: "login" });
    await expect(mcp.authorizeStatus("alice", "a", "att_1")).resolves.toEqual({ status: "pending" });
    expect(await mcp.authorizeComplete("alice", "a", "att_1", "fixture-code")).toBe(true);
    await mcp.authorizeCancel("alice", "a", "att_1");
    const target = { directory: "/ws", integrationID: "mcp_1", attemptID: "att_1" };
    expect(status).toHaveBeenCalledWith(target);
    expect(fake.log.oauthCompletes).toEqual([{ ...target, code: "fixture-code" }]);
    expect(cancel).toHaveBeenCalledWith(target);
  });

  it("keeps a disabled registration disabled when requesting OAuth authorization", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: aliceGlobalName, status: "disabled", integrationID: "mcp_1" }],
      integrations: [{
        id: "mcp_1",
        name: aliceGlobalName,
        metadata: { source: "mcp" },
        methods: [{ id: "login", type: "oauth", label: "a" }],
        connections: [],
      }],
    });
    const mcp = make(fake, storeStub({
      listMcpServers: () => [server()],
      listMcpDisabled: () => new Set(["a"]),
    }));

    expect(await mcp.authorize("alice", "a")).toMatchObject({ attemptID: "att_1" });
    expect(fake.log.mcpAdds).toMatchObject([{ server: aliceGlobalName, config: { disabled: true } }]);
    expect(fake.log.connects).toEqual([]);
  });

  it("reports runtime status and the credential-backed authorization", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: aliceGlobalName, status: "connected", integrationID: "mcp_1" }],
      integrations: [
        {
          id: "mcp_1",
          name: aliceGlobalName,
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
      mcpList: [{ name: aliceGlobalName, status: "needs_auth", integrationID: "mcp_1" }],
      integrations: [
        {
          id: "mcp_1",
          name: aliceGlobalName,
          metadata: { source: "mcp" },
          methods: [{ id: "login", type: "oauth", label: "a" }],
          connections: [{ type: "credential" }],
        },
      ],
    });
    const mcp = make(fake, storeStub({ listMcpServers: () => [server()] }));

    expect(await mcp.list("alice")).toMatchObject([{ name: "a", authorized: false, status: "needs_auth" }]);
  });

  it("reports only the current workspace and entry's authorization state", async () => {
    const bobGlobalName = "_bv1_22b8f5f393dccc3f5ffd5fc0";
    const fake = createFakeHost({ integrations: [
      {
        id: "alice_global",
        name: aliceGlobalName,
        metadata: { source: "mcp" },
        methods: [],
        connections: [{ type: "credential", status: { status: "connected" } }],
      },
      { id: "bob_global", name: bobGlobalName, metadata: { source: "mcp" }, methods: [], connections: [] },
    ] });
    vi.spyOn(fake.host.mcp, "list").mockImplementation(async (directory) => directory === "/ws/alice"
      ? [{ name: aliceGlobalName, status: "connected", integrationID: "alice_global" }]
      : [{ name: bobGlobalName, status: "needs_auth", integrationID: "bob_global" }]);
    let personal: McpServer[] = [];
    const mcp = createMcpAccess({
      host: fake.host,
      directoryOf: (userId) => `/ws/${userId}`,
      store: storeStub({
        listMcpServers: () => [server()],
        listUserMcpServers: (userId) => userId === "alice" ? personal : [],
        addUserMcpServer: (_userId, value) => personal.push(value),
        removeUserMcpServer: () => { personal = []; },
      }),
    });

    expect(await mcp.list("alice")).toMatchObject([{ name: "a", authorized: true, personal: false }]);
    expect(await mcp.list("bob")).toMatchObject([{ name: "a", authorized: false, personal: false, status: "needs_auth" }]);
    await mcp.add("alice", { name: "a", url: "http://a", oauth: true });
    expect(fake.log.disconnects).toEqual([{ directory: "/ws/alice", server: aliceGlobalName }]);
    expect(await mcp.list("alice")).toMatchObject([{ name: "a", authorized: false, personal: true }]);
    await mcp.remove("alice", "a");
    await mcp.prepare("alice", "/ws/alice");
    expect(await mcp.list("alice")).toMatchObject([{ name: "a", authorized: true, personal: false }]);
  });

  it("does not report an old OAuth registration as a same-named imported non-OAuth server", async () => {
    const fake = createFakeHost({
      mcpList: [{ name: aliceGlobalName, status: "needs_auth", integrationID: "mcp_1" }],
    });
    const mcp = make(fake, storeStub({
      listMcpServers: () => [server(), plainServer(aliceGlobalName)],
    }));

    expect(await mcp.list("alice")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "a", authorized: false, status: "idle" }),
      expect.objectContaining({ name: aliceGlobalName, oauth: false, status: "idle" }),
    ]));
    await expect(mcp.authorize("alice", "a")).resolves.toBeUndefined();
    expect(fake.log.mcpAdds).toEqual([]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await mcp.prepare("alice", "/ws");
      expect(fake.log.disconnects).toEqual([{ directory: "/ws", server: aliceGlobalName }]);
      expect(fake.log.mcpAdds).toMatchObject([{ server: aliceGlobalName, config: { oauth: false } }]);
    } finally {
      error.mockRestore();
    }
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
      name: aliceGlobalName,
      metadata: { source: "mcp" },
      methods: [{ id: "login", type: "oauth", label: "a" }],
      connections: [],
    };
    const registered = { name: aliceGlobalName, status: "needs_auth", integrationID: integration.id };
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
      const fake = createFakeHost({ mcpList: [registered], integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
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

    it("does not route a pending callback to a replacement personal registration", async () => {
      const runtime = [registered];
      const fake = createFakeHost({ mcpList: runtime, integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
      const add = vi.spyOn(fake.host.mcp, "add");
      const personal: McpServer[] = [];
      const mcp = createMcpAccess({
        host: fake.host,
        store: storeStub({
          listMcpServers: () => [server()],
          listUserMcpServers: () => personal,
          addUserMcpServer: (_userId, value) => personal.push(value),
        }),
        directoryOf: () => "/ws",
        redirectUri: REDIRECT,
      });
      expect(await mcp.authorize("alice", "a")).toBeDefined();
      await mcp.add("alice", { name: "a", url: "http://a", oauth: true });
      const name = add.mock.lastCall![0].server;
      runtime.push({ name, status: "needs_auth", integrationID: "mcp_personal" });

      expect(await mcp.authorizeCallback("?code=c1&state=s1")).toBe(false);
      expect(fake.log.oauthCompletes).toEqual([]);
    });

    it("ignores a callback whose state is unknown", async () => {
      const fake = createFakeHost({ mcpList: [registered], integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
      const mcp = withRedirect(fake);
      await mcp.authorize("alice", "a");

      expect(await mcp.authorizeCallback("?code=c1&state=other")).toBe(false);
      expect(await mcp.authorizeCallback("?code=c1")).toBe(false);
      expect(fake.log.oauthCompletes).toEqual([]);
    });

    it("drops an attempt that was not finished in time", async () => {
      vi.useFakeTimers();
      try {
        const fake = createFakeHost({ mcpList: [registered], integrations: [integration], oauthUrl: "http://auth/1?state=s1" });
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
