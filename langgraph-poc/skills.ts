import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";

const metadataSchema = z.object({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  description: z.string().trim().min(1).max(1024),
});

export async function discoverSkills() {
  const skills = new Map<string, { description: string; body: string }>();
  // Load the bundled example first; a repository Skill with the same name takes precedence.
  for (const root of [new URL("./skills/", import.meta.url), new URL("../skills/", import.meta.url)]) {
    const folders = await readdir(root, { withFileTypes: true });
    for (const folder of folders.filter((entry) => entry.isDirectory())) {
      const directory = join(fileURLToPath(root), folder.name);
      const files = await readdir(directory, { withFileTypes: true });
      if (!files.some((file) => file.name === "SKILL.md" && file.isFile())) continue;

      const source = await readFile(join(directory, "SKILL.md"), "utf8");
      const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
      if (!frontmatter) {
        console.warn(`忽略 Skill ${folder.name}：缺少 YAML frontmatter`);
        continue;
      }
      try {
        const { name, description } = metadataSchema.parse(parse(frontmatter[1], { maxAliasCount: 0 }));
        const body = source.slice(frontmatter[0].length).trim();
        if (name !== folder.name || !body) throw new Error("name 须与目录同名，正文不能为空");
        skills.set(name, { description, body });
      } catch {
        console.warn(`忽略 Skill ${folder.name}：需要与目录同名的 name、有效的 description 和非空正文`);
      }
    }
  }
  return skills;
}
