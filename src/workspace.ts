import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { McpServer, Store } from "./store.ts";

export const isSafeUserId = (userId: string) => /^[A-Za-z0-9_-]{1,64}$/.test(userId);

export const DISABLED_TOOLS = [
  "bash",
  "edit",
  "read",
  "write",
  "glob",
  "grep",
  "shell",
  "webfetch",
  "websearch",
  "subagent",
  "generate_image",
  "generate_video",
  "execute",
  "search",
  "automation_create",
  "automation_delete",
  "automation_list",
  "automation_pause",
  "automation_resume",
  "opencode_list_mcp_events",
  "opencode_list_mcp_resources",
  "opencode_models",
  "opencode_read_mcp_resource",
  "opencode_session_move",
  "opencode_session_rename",
  "opencode_worktree_create",
  "opencode_worktree_list",
  "opencode_worktree_remove",
];

export function buildWorkspaceConfig(servers: McpServer[]) {
  return {
    mcp: {
      servers: Object.fromEntries(
        servers.filter((s) => s.oauth === null).map((s) => [s.name, { type: "remote", url: s.url }]),
      ),
    },
  };
}

export function createWorkspaces(deps: { store: Pick<Store, "listMcpServers">; rootDir: string; skillsDir: string }) {
  const directoryFor = (userId: string) => {
    if (!isSafeUserId(userId)) throw new Error("非法的用户 ID");
    return join(deps.rootDir, userId);
  };

  return {
    directoryFor,
    existingDirectoryFor: (userId: string) => {
      const directory = directoryFor(userId);
      return existsSync(directory) ? directory : undefined;
    },

    async provision(userId: string): Promise<{ directory: string }> {
      const directory = directoryFor(userId);
      await mkdir(directory, { recursive: true });

      await writeFile(
        join(directory, "opencode.jsonc"),
        JSON.stringify(buildWorkspaceConfig(deps.store.listMcpServers()), null, 2),
      );

      const entries = await readdir(deps.skillsDir, { withFileTypes: true });
      const dirs = entries.filter((e) => e.isDirectory());
      await mkdir(join(directory, ".agents", "skills"), { recursive: true });
      await Promise.all(
        dirs.map((e) =>
          cp(join(deps.skillsDir, e.name), join(directory, ".agents", "skills", e.name), { recursive: true, force: true }),
        ),
      );
      return { directory };
    },
  };
}
