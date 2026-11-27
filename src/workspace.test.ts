import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "./store.ts";
import { createWorkspaces, isSafeUserId } from "./workspace.ts";

let root: string;
let skillsDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bv-ws-"));
  skillsDir = join(root, "skills");
  await mkdir(join(skillsDir, "demo"), { recursive: true });
  await writeFile(join(skillsDir, "demo", "SKILL.md"), "---\nname: demo\ndescription: d\n---\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("workspace provisioning", () => {
  it("writes only public MCP servers, copies skills, and keeps tools out of the workspace", async () => {
    const store = openStore(":memory:");
    store.addMcpServer({ name: "public", url: "http://p", oauth: null });
    store.addMcpServer({
      name: "secure",
      url: "http://s",
      oauth: { authorizationUrl: "http://a", tokenUrl: "http://t", clientId: "c" },
    });
    const ws = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });

    const { directory } = await ws.provision("alice");

    const config = JSON.parse(await readFile(join(directory, "opencode.jsonc"), "utf8"));
    expect(Object.keys(config.mcp.servers)).toEqual(["public"]);
    expect(config.tools).toBeUndefined();
    expect(await readdir(join(directory, ".agents", "skills"))).toEqual(["demo"]);
    expect(ws.directoryFor("alice")).toBe(directory);
    expect(ws.existingDirectoryFor("alice")).toBe(directory);
    store.close();
  });

  it("rejects user ids that could escape the root directory", () => {
    expect(isSafeUserId("alice")).toBe(true);
    expect(isSafeUserId("../etc")).toBe(false);
    expect(isSafeUserId("a/b")).toBe(false);
  });

  it("reports no existing directory before provisioning", () => {
    const store = openStore(":memory:");
    const ws = createWorkspaces({ store, rootDir: join(root, "users"), skillsDir });
    expect(ws.existingDirectoryFor("alice")).toBeUndefined();
    store.close();
  });
});
