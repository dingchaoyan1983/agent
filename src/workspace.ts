import { cp, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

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

export function createWorkspaces(deps: { rootDir: string; skillsDir: string }) {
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
