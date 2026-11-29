// The only things an agent can do. Every tool runs inside the sandbox; the working copy comes from
// the runtime context, so no agent can reach another run's. Refusals are answers, not exceptions:
// the model reads them and adjusts.
import { type ToolRuntime, tool } from "@langchain/core/tools";
import * as z from "zod";
import { CODE_TOOLS } from "./code-tools";
import { isFormatted, tidy, typecheck } from "./gates";
import { editDenied } from "./policy";
import type { Spend } from "./spend";
import type { Workspace } from "./workspace";

/** What a running agent works with. Never in the graph state, so never in a checkpoint. */
export const AgentContext = z.object({
  run: z.string(),
  step: z.string(),
  ws: z.custom<Workspace>(),
  spend: z.custom<Spend>(),
  /** The workspaces whose tests may be run. */
  workspaces: z.array(z.string()),
  /** The syntax pass: every edit is followed by a type check, and the Engineer reads its result. */
  checkTypesAfterEdit: z.boolean().optional(),
});
export type AgentContext = z.infer<typeof AgentContext>;
type Run = ToolRuntime<unknown, typeof AgentContext>;

const show = (r: Record<string, unknown> & { ok: boolean; error?: string }) =>
  r.ok ? null : `REFUSED: ${r.error}`;

export const listFiles = tool(
  async ({ dir }, rt: Run) => {
    const r = await rt.context.ws.file("list", { dir });
    return show(r) ?? (r.files as string[]).join("\n").slice(0, 5000);
  },
  {
    name: "list_files",
    description: "List the files under a folder of the repository.",
    schema: z.object({ dir: z.string().describe('Such as "apps/api/src"') }),
  },
);

export const searchCode = tool(
  async ({ text, dir }, rt: Run) => {
    const r = await rt.context.ws.file("search", { text, dir: dir || "." });
    if (!r.ok) return `REFUSED: ${r.error}`;
    const found = r.matches as string[];
    if (!found.length) return "No matches. Try a shorter or different text.";
    const more = Number(r.more) ? `\n(${r.more} more; search narrower)` : "";
    return found.join("\n").slice(0, 4000) + more;
  },
  {
    name: "search_code",
    description:
      "Find an exact text (not a pattern) in the source. Returns path:line:text.",
    schema: z.object({
      text: z.string().min(2),
      dir: z.string().nullable().describe("Only under this folder, or null"),
    }),
  },
);

export const readFile = tool(
  async ({ path, from }, rt: Run) => {
    const r = await rt.context.ws.file("read", { path, from: from ?? 1 });
    return show(r) ?? `${r.path} (${r.lines} lines)\n${r.text}`;
  },
  {
    name: "read_file",
    description:
      "Read up to 150 lines of a file. Each line starts with its number and a tab, which are not part of the file.",
    schema: z.object({
      path: z.string(),
      from: z.number().int().nullable().describe("First line, or null for 1"),
    }),
  },
);

export const runTests = tool(
  async ({ workspace, files }, rt: Run) => {
    if (!rt.context.workspaces.includes(workspace))
      return `REFUSED: workspace must be one of ${rt.context.workspaces.join(", ")}`;
    const clean = files.map((f) => f.replace(`${workspace}/`, ""));
    if (clean.some((f) => !/^[\w./-]+$/.test(f) || f.startsWith("-")))
      return "REFUSED: files must be plain paths of test files";
    const r = await rt.context.ws.tests(workspace, clean);
    if (!r.cases.length) return `No test ran:\n${r.output.slice(-900)}`;
    const bad = r.cases.filter((c) => c.failed);
    return bad.length
      ? `${bad.length} of ${r.cases.length} failed\n${bad
          .slice(0, 4)
          .map((c) => `- ${c.name}\n${c.message.slice(0, 500)}`)
          .join("\n")}`
      : `All ${r.cases.length} passed.`;
  },
  {
    name: "run_tests",
    description:
      "Run test files of one workspace (all of its tests when files is empty).",
    schema: z.object({
      workspace: z.string().describe('Such as "apps/api"'),
      files: z.array(z.string()).max(5),
    }),
  },
);

export const editFile = tool(
  async ({ path, old_text, new_text }, rt: Run) => {
    const why = editDenied(path);
    if (why) return `REFUSED: ${path} may not be changed: ${why}`;
    const { ws } = rt.context;
    // Only a file that was already formatted is formatted again: formatting a whole untidy file
    // turns a one-line fix into a large, noisy diff.
    const formatted = await isFormatted(ws, path);
    const r = await ws.file("edit", { path, old_text, new_text });
    if (!r.ok) return `REFUSED: ${r.error}`;
    if (formatted) await tidy(ws, [String(r.edited)]);
    if (rt.context.checkTypesAfterEdit) {
      const errors = await typecheck(ws).catch(
        (e) => `the type checker could not run: ${String(e).slice(0, 200)}`,
      );
      return `Edited ${r.edited}. Type check now: ${errors ?? "no type errors."}`;
    }
    return `Edited ${r.edited}. Run the failing tests and run_typecheck now.`;
  },
  {
    name: "edit_file",
    description:
      "Replace one exact piece of a source file. old_text must be copied exactly from read_file and appear once.",
    schema: z.object({
      path: z.string(),
      old_text: z.string().min(1),
      new_text: z.string(),
    }),
  },
);

/** The same type check Verify runs, on the working copy as it is now. */
export const runTypecheck = tool(
  async (_input, rt: Run) => {
    try {
      const errors = await typecheck(rt.context.ws);
      return errors
        ? `Type errors remain:
${errors}`
        : "No type errors.";
    } catch (e) {
      return `REFUSED: the type checker could not run: ${String(e).slice(0, 200)}`;
    }
  },
  {
    name: "run_typecheck",
    description:
      "Run the repository's type checker (npm run typecheck, the same check Verify runs). Every file with errors is listed. Call it before you answer fixed.",
    schema: z.object({}),
  },
);

/** Where a test file of a workspace lives in the repository ("." is the root workspace). */
export const testPath = (workspace: string, file: string) =>
  workspace === "." ? file : `${workspace}/${file}`;

/**
 * The Reproducer's only write: one NEW test file. Checked here, on the host: inside a test
 * workspace, a test file name, never a file the repository already has. It cannot touch source.
 */
export const writeTest = tool(
  async ({ workspace, file, content }, rt: Run) => {
    const { ws, workspaces } = rt.context;
    if (!workspaces.includes(workspace))
      return `REFUSED: workspace must be one of ${workspaces.join(", ")}`;
    const clean = file
      .replaceAll("\\", "/")
      .replace(/^\.?\//, "")
      .replace(workspace === "." ? /^$/ : `${workspace}/`, "");
    if (
      clean.includes("..") ||
      clean.startsWith("-") ||
      !/^[\w./-]+\.(test|spec)\.(ts|tsx|js|mjs)$/.test(clean)
    )
      return 'REFUSED: file must be a new test file path inside the workspace, such as "src/rox-repro.test.ts"';
    const path = testPath(workspace, clean);
    const tracked = await ws.exec([
      "git",
      "-C",
      ws.root,
      "ls-files",
      "--error-unmatch",
      "--",
      path,
    ]);
    if (tracked.code === 0)
      return `REFUSED: ${path} already exists in the repository. Write a new file instead.`;
    const r = await ws.exec(
      [
        "sh",
        "-c",
        'mkdir -p "$(dirname "$1")" && cat > "$1"',
        "sh",
        `${ws.root}/${path}`,
      ],
      content,
    );
    if (r.code !== 0)
      return `REFUSED: could not write ${path}: ${r.stderr.slice(0, 200)}`;
    return `Wrote ${path}. Run it: run_tests with workspace "${workspace}" and files ["${clean}"].`;
  },
  {
    name: "write_test",
    description:
      "Create (or rewrite) your one new test file. The whole file content each time. Existing files cannot be changed.",
    schema: z.object({
      workspace: z.string().describe('Such as "apps/api"'),
      file: z
        .string()
        .describe('Path inside the workspace, such as "src/rox-repro.test.ts"'),
      content: z.string().max(20_000),
    }),
  },
);

/**
 * U5: the read tools. `search_code` is Agent_2's upgraded search (regex, word, glob, context,
 * every JS/TS extension); find_symbol, outline_file, find_references and reach come from the code
 * index. The old exact-text `searchCode` above stays for reference only.
 */
export const READ_TOOLS = [listFiles, readFile, ...CODE_TOOLS];
void searchCode;
export const ENGINEER_TOOLS = [...READ_TOOLS, editFile, runTests, runTypecheck];
/** Reads the code, writes one new test, runs it. No edit of anything that exists. */
export const REPRODUCER_TOOLS = [...READ_TOOLS, writeTest, runTests];
