// Agent Skills (https://agentskills.io/specification), loaded the way the standard describes:
//
//   1. Discovery   name + description of each skill go in the prompt (about 100 tokens each)
//   2. Activation  load_skill(name) returns the SKILL.md body
//   3. Resources   load_skill(name, file) returns one file the body links to (references/...)
//
// A skill is skills/<name>/SKILL.md. Rox's own key `metadata.rox-app` says which app's subagent
// sees it, so a new app (AWS, Cloudflare, ...) needs only its skill folder, never a prompt edit.
// Files are read on every call: an edited skill counts from the next question, without a restart.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { tool } from "@langchain/core/tools";
import { z } from "zod";

export const LOAD_SKILL_TOOL = "load_skill";
/** The metadata key that ties a skill to one app's subagent. */
export const APP_KEY = "rox-app";

export type Skill = {
  name: string;
  description: string;
  metadata: Record<string, string>;
  body: string;
  dir: string;
};

const NAME = /^(?!-)(?!.*--)[a-z0-9-]{1,64}(?<!-)$/;
const MAX_FILE_CHARS = 20_000;

/** The skills folder: ROX_SKILLS_DIR, else skills/ at the app root (or one level up, for tests run in agent/). */
async function skillsRoot(): Promise<string | null> {
  const set = process.env.ROX_SKILLS_DIR?.trim();
  for (const dir of [
    ...(set ? [set] : []),
    path.join(process.cwd(), "skills"),
    path.join(process.cwd(), "..", "skills"),
  ]) {
    try {
      await readdir(dir);
      return dir;
    } catch {
      // try the next
    }
  }
  return null;
}

const unquote = (v: string) => {
  const t = v.trim();
  return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t;
};

/**
 * The frontmatter subset the spec uses: `key: value` lines and one level of nested map
 * (`metadata:`). Throws with the reason when a SKILL.md breaks the spec.
 */
export function parseSkill(text: string, dirName: string): Omit<Skill, "dir"> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m)
    throw new Error(
      "SKILL.md must start with YAML frontmatter between --- lines",
    );
  const fields: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  let nested: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const inner = /^\s+([\w.-]+):\s*(.*)$/.exec(line);
    if (inner && nested === "metadata") {
      metadata[inner[1]] = unquote(inner[2]);
      continue;
    }
    const top = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!top)
      throw new Error(`frontmatter line not understood: ${line.slice(0, 60)}`);
    nested = top[2].trim() ? null : top[1];
    if (!nested) fields[top[1]] = unquote(top[2]);
  }
  const name = fields.name ?? "";
  const description = fields.description ?? "";
  if (!NAME.test(name))
    throw new Error(
      `name "${name}" must be 1-64 lowercase letters, digits and single hyphens`,
    );
  if (name !== dirName)
    throw new Error(`name "${name}" must match its folder "${dirName}"`);
  if (!description || description.length > 1024)
    throw new Error("description must be 1-1024 characters");
  return { name, description, metadata, body: m[2].trim() };
}

/** Every valid skill, and the reason for each one that is not. */
export async function listSkills(): Promise<{
  skills: Skill[];
  invalid: string[];
}> {
  const root = await skillsRoot();
  if (!root) return { skills: [], invalid: [] };
  const skills: Skill[] = [];
  const invalid: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      const text = await readFile(path.join(dir, "SKILL.md"), "utf8");
      skills.push({ ...parseSkill(text, entry.name), dir });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      invalid.push(`${entry.name}: ${(error as Error).message}`);
    }
  }
  return {
    skills: skills.sort((a, b) => a.name.localeCompare(b.name)),
    invalid,
  };
}

/** The skills one app's subagent may use. */
export async function skillsFor(app: string): Promise<Skill[]> {
  return (await listSkills()).skills.filter((s) => s.metadata[APP_KEY] === app);
}

/** Stage 1: what goes in the prompt. Empty when the app has no skills. */
export function discoveryText(skills: Skill[]): string {
  if (!skills.length) return "";
  return `Skills (call ${LOAD_SKILL_TOOL} with a skill's name before you query, when its description fits the question):\n${skills
    .map((s) => `- ${s.name}: ${s.description}`)
    .join("\n")}`;
}

/** Stages 2 and 3: the body, or one file inside the skill's folder. */
export async function readSkill(
  skills: Skill[],
  name: string,
  file?: string,
): Promise<{ text: string; file: string }> {
  const skill = skills.find((s) => s.name === name.trim());
  if (!skill)
    throw new Error(
      `No skill "${name.slice(0, 64)}". Skills: ${skills.map((s) => s.name).join(", ") || "none"}.`,
    );
  if (!file?.trim()) return { text: skill.body, file: "SKILL.md" };
  const rel = file.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const full = path.resolve(skill.dir, rel);
  if (
    !full.startsWith(path.resolve(skill.dir) + path.sep) ||
    !/\.(md|txt)$/i.test(rel)
  )
    throw new Error(
      `"${rel.slice(0, 80)}" is not a text file of skill ${skill.name}.`,
    );
  try {
    const text = await readFile(full, "utf8");
    return { text: text.slice(0, MAX_FILE_CHARS), file: rel };
  } catch {
    throw new Error(`Skill ${skill.name} has no file "${rel.slice(0, 80)}".`);
  }
}

/** The subagent's tool for activating a skill and reading the files it links to. */
export function loadSkillTool(skills: Skill[]) {
  return tool(
    async ({ name, file }: { name: string; file?: string }) => {
      try {
        const { text, file: read } = await readSkill(skills, name, file);
        return read === "SKILL.md" ? text : `# ${name}/${read}\n\n${text}`;
      } catch (error) {
        return `Error: ${(error as Error).message}`;
      }
    },
    {
      name: LOAD_SKILL_TOOL,
      description:
        "Loads a skill's instructions. Pass file (a path the instructions link to, like references/spikes.md) to read one of its reference files.",
      schema: z.object({
        name: z.string().describe("The skill's name, from the Skills list."),
        file: z
          .string()
          .optional()
          .describe(
            "A file the skill links to, relative to the skill, e.g. references/spikes.md.",
          ),
      }),
    },
  );
}
