import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
  it("syncs skills into the workspace and writes no MCP config", async () => {
    const ws = createWorkspaces({ rootDir: join(root, "users"), skillsDir });

    const { directory } = await ws.provision("alice");

    expect(existsSync(join(directory, "opencode.jsonc"))).toBe(false);
    expect(await readdir(join(directory, ".agents", "skills"))).toEqual(["demo"]);
    expect(ws.directoryFor("alice")).toBe(directory);
    expect(ws.existingDirectoryFor("alice")).toBe(directory);
  });

  it("rejects user ids that could escape the root directory", () => {
    expect(isSafeUserId("alice")).toBe(true);
    expect(isSafeUserId("../etc")).toBe(false);
    expect(isSafeUserId("a/b")).toBe(false);
  });

  it("reports no existing directory before provisioning", () => {
    const ws = createWorkspaces({ rootDir: join(root, "users"), skillsDir });
    expect(ws.existingDirectoryFor("alice")).toBeUndefined();
  });
});
