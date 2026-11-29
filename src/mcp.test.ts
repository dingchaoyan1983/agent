import { describe, it, expect } from "vitest";
import { createMcpAccess } from "./mcp.ts";
import type { McpOutcome } from "./host.ts";
import { createFakeHost } from "../test/helpers/fake-host.ts";

const setup = (
  o: { servers?: string[]; tokens?: Record<string, string | null>; mcp?: Record<string, McpOutcome> } = {},
) => {
  const names = o.servers ?? ["a"];
  const tokenCalls: string[] = [];
  const fake = createFakeHost({ mcp: o.mcp });
  const store = {
    listMcpServers: () => [
      ...names.map((name) => ({
        name,
        url: `http://${name}.local/mcp`,
        oauth: { authorizationUrl: "x", tokenUrl: "y", clientId: "c" },
      })),
      { name: "plain", url: "http://plain.local/mcp", oauth: null },
    ],
  };
  const oauth = {
    accessToken: async (_userId: string, name: string) => {
      tokenCalls.push(name);
      return o.tokens && name in o.tokens ? o.tokens[name] : `tok-${name}`;
    },
  };
  return { fake, tokenCalls, mcp: createMcpAccess({ host: fake.host, store: store as any, oauth: oauth as any, directoryOf: () => "/ws/alice" }) };
};

const prepare = (s: ReturnType<typeof setup>) => s.mcp.prepare("alice", "/ws/alice");

describe("createMcpAccess.prepare", () => {
  it("connects every OAuth server with its URL and token and reports ready", async () => {
    const s = setup({ servers: ["a", "b"] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.fake.log.connects).toEqual([
      { directory: "/ws/alice", server: "a", url: "http://a.local/mcp", token: "tok-a" },
      { directory: "/ws/alice", server: "b", url: "http://b.local/mcp", token: "tok-b" },
    ]);
  });

  it("fetches each token once and ignores servers without OAuth", async () => {
    const s = setup({ servers: ["a", "b"] });
    await prepare(s);
    expect(s.tokenCalls).toEqual(["a", "b"]);
  });

  it("is ready without touching the host when no OAuth server is registered", async () => {
    const s = setup({ servers: [] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.tokenCalls).toEqual([]);
    expect(s.fake.log.connects).toEqual([]);
  });

  it("returns auth-required listing every missing credential, without connecting anything", async () => {
    const s = setup({ servers: ["a", "b", "c"], tokens: { a: null, c: null } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a", "c"] });
    expect(s.fake.log.connects).toEqual([]);
  });

  it("returns auth-required when the server rejects the token", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "needs-auth" } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a"] });
  });

  it("returns unavailable for a server the host could not connect, and still connects the others", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
    expect(s.fake.log.connects).toHaveLength(2);
  });

  it("prefers auth-required when one server needs auth and another is unavailable", async () => {
    const s = setup({ servers: ["a", "b"], mcp: { a: "unavailable", b: "needs-auth" } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["b"] });
  });

  it("lets a token lookup failure propagate", async () => {
    const fake = createFakeHost();
    const mcp = createMcpAccess({
      host: fake.host,
      store: { listMcpServers: () => [{ name: "a", url: "http://a", oauth: {} }] } as any,
      oauth: {
        accessToken: async () => {
          throw new Error("token endpoint down");
        },
      } as any,
      directoryOf: () => "/ws/alice",
    });
    await expect(mcp.prepare("alice", "/ws/alice")).rejects.toThrow("token endpoint down");
  });
});

describe("createMcpAccess.list", () => {
  it("combines the registered servers, runtime status and credential", async () => {
    const fake = createFakeHost({ mcpList: [{ name: "a", status: "connected" }] });
    const mcp = createMcpAccess({
      host: fake.host,
      store: {
        listMcpServers: () => [
          { name: "a", url: "http://a", oauth: null },
          { name: "b", url: "http://b", oauth: {} },
          { name: "c", url: "http://c", oauth: {} },
        ],
        getCredential: (userId: string, server: string) => (server === "b" ? "cipher" : undefined),
      } as any,
      oauth: { accessToken: async () => null } as any,
      directoryOf: () => "/ws/alice",
    });

    expect(await mcp.list("alice")).toEqual([
      { name: "a", url: "http://a", oauth: false, authorized: true, status: "connected" },
      { name: "b", url: "http://b", oauth: true, authorized: true, status: "idle" },
      { name: "c", url: "http://c", oauth: true, authorized: false, status: "idle" },
    ]);
  });
});
