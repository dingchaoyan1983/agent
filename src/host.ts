import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OpenCode } from "@opencode/sdk";

export type Host = Awaited<ReturnType<typeof OpenCode.create>>;
export type LogEntry = { message: string; attributes?: unknown };

export type HostOptions = {
  databasePath?: string;
  isolatedHome?: string;
  providers?: Record<string, unknown>;
  onLog?: (entry: LogEntry) => void;
};

export async function createHost(options: HostOptions = {}): Promise<Host> {
  if (options.isolatedHome) await isolate(options.isolatedHome, options.providers ?? {});
  const { OpenCode } = await import("@opencode/sdk");
  return OpenCode.create({
    log: {
      level: "warn",
      emit: (entry: LogEntry) => {
        options.onLog?.(entry);
        console.error(entry.message, entry.attributes ?? "");
      },
    },
    ...(options.databasePath ? { database: { path: options.databasePath } } : {}),
  });
}

async function isolate(home: string, providers: Record<string, unknown>) {
  const configDir = join(home, ".config", "opencode");
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, "opencode.jsonc"), JSON.stringify({ providers }, null, 2));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  process.env.APPDATA = join(home, "AppData", "Roaming");
  process.env.LOCALAPPDATA = join(home, "AppData", "Local");
}
