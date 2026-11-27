import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMcpAccess } from "./mcp.ts";

type Status = { status: string; error?: string } | null;

const setup = (
  o: {
    servers?: string[];
    tokens?: Record<string, string | null>;
    statuses?: Record<string, Status>;
    throwOn?: { add?: string; connect?: string; list?: boolean };
  } = {},
) => {
  const names = o.servers ?? ["a"];
  const calls = { tokens: [] as string[], add: [] as any[], connect: [] as any[] };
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
      calls.tokens.push(name);
      return o.tokens && name in o.tokens ? o.tokens[name] : `tok-${name}`;
    },
  };
  const host = {
    mcp: {
      add: async (input: any) => {
        if (o.throwOn?.add === input.server) throw new Error("add boom");
        calls.add.push(input);
      },
      connect: async (input: any) => {
        if (o.throwOn?.connect === input.server) throw new Error("connect boom");
        calls.connect.push(input);
      },
      list: async () => {
        if (o.throwOn?.list) throw new Error("list boom");
        return {
          data: names.flatMap((name) => {
            const status = o.statuses && name in o.statuses ? o.statuses[name] : { status: "connected" };
            return status ? [{ name, status }] : [];
          }),
        };
      },
    },
  };
  return { calls, mcp: createMcpAccess({ host: host as any, store: store as any, oauth: oauth as any }) };
};

const prepare = (s: ReturnType<typeof setup>) => s.mcp.prepare("alice", "/ws/alice");
const location = { directory: "/ws/alice" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMcpAccess.prepare", () => {
  it("adds and connects every OAuth server with its token and reports ready", async () => {
    const s = setup({ servers: ["a", "b"] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.calls.add).toEqual([
      { server: "a", location, config: { type: "remote", url: "http://a.local/mcp", headers: { Authorization: "Bearer tok-a" } } },
      { server: "b", location, config: { type: "remote", url: "http://b.local/mcp", headers: { Authorization: "Bearer tok-b" } } },
    ]);
    expect(s.calls.connect).toEqual([
      { server: "a", location },
      { server: "b", location },
    ]);
  });

  it("fetches each token once and ignores servers without OAuth", async () => {
    const s = setup({ servers: ["a", "b"] });
    await prepare(s);
    expect(s.calls.tokens).toEqual(["a", "b"]);
  });

  it("is ready without touching the host when no OAuth server is registered", async () => {
    const s = setup({ servers: [] });
    expect(await prepare(s)).toEqual({ kind: "ready" });
    expect(s.calls).toEqual({ tokens: [], add: [], connect: [] });
  });

  it("returns auth-required listing every missing credential, without adding or connecting", async () => {
    const s = setup({ servers: ["a", "b", "c"], tokens: { a: null, c: null } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a", "c"] });
    expect(s.calls.add).toEqual([]);
    expect(s.calls.connect).toEqual([]);
  });

  it("returns auth-required when the server rejects the token", async () => {
    const s = setup({ servers: ["a", "b"], statuses: { a: { status: "needs_auth", error: "Unauthorized" } } });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["a"] });
  });

  it.each([
    ["failed", { status: "failed", error: "fetch failed" }],
    ["pending", { status: "pending" }],
    ["disabled", { status: "disabled" }],
    ["absent from the list", null],
  ] as [string, Status][])("returns unavailable when the server is %s", async (_label, status) => {
    const s = setup({ servers: ["a", "b"], statuses: { a: status } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
  });

  it("prefers auth-required when one server needs auth and another is unavailable", async () => {
    const s = setup({
      servers: ["a", "b"],
      statuses: { a: { status: "failed", error: "down" }, b: { status: "needs_auth", error: "Unauthorized" } },
    });
    expect(await prepare(s)).toEqual({ kind: "auth-required", servers: ["b"] });
  });

  it("marks a server unavailable when add throws, and still connects the others", async () => {
    const s = setup({ servers: ["a", "b"], throwOn: { add: "a" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
    expect(s.calls.connect).toEqual([{ server: "b", location }]);
  });

  it("marks a server unavailable when connect throws", async () => {
    const s = setup({ servers: ["a"], throwOn: { connect: "a" } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a"] });
  });

  it("marks servers unavailable when list throws", async () => {
    const s = setup({ servers: ["a", "b"], throwOn: { list: true } });
    expect(await prepare(s)).toEqual({ kind: "unavailable", servers: ["a", "b"] });
  });

  it("keeps internal error text out of the result", async () => {
    const s = setup({ statuses: { a: { status: "failed", error: "fetch failed: internal-secret-host" } } });
    expect(JSON.stringify(await prepare(s))).not.toContain("internal-secret-host");
  });

  it("lets a token lookup failure propagate", async () => {
    const mcp = createMcpAccess({
      host: {} as any,
      store: { listMcpServers: () => [{ name: "a", url: "http://a", oauth: {} }] } as any,
      oauth: {
        accessToken: async () => {
          throw new Error("token endpoint down");
        },
      } as any,
    });
    await expect(mcp.prepare("alice", "/ws/alice")).rejects.toThrow("token endpoint down");
  });
});
