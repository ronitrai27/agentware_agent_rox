// Verify: code decides whether a fix is good, never a model. The patch is applied to a fresh copy
// that the agent never touched, and every gate must pass.
import { inspectPatch } from "./policy";
import type { Workspace } from "./workspace";

export type TestId = { ws: string; file: string; name: string };
export type Failing = TestId & { message: string };

/** What the fix has to make true, frozen before any edit. */
export type Contract = {
  tests: Failing[];
  /** The type checker failed before the fix, so it has to pass after it. */
  typecheck: string | null;
};
/** Tests that passed before the fix, so they have to pass after it. */
export type Baseline = { workspaces: string[]; passing: TestId[] };

export type Gate = {
  name: string;
  group: Group;
  ok: boolean;
  detail: string;
  ms: number;
  /** Not run, and why. A skipped check never counts as passed. */
  skipped?: string;
  /** The check itself could not run (the sandbox, not the fix, failed). */
  env?: boolean;
};

/**
 * Output that means the sandbox failed, not the fix: a read-only or full disk, memory, a killed
 * process, Docker itself. Such a failure is retried in a fresh copy and never counts as a failed
 * attempt (it once refused a correct fix three times: a read-only .next folder).
 */
const ENVIRONMENT =
  /\bEROFS\b|read-only file system|\bENOSPC\b|no space left on device|\bENOMEM\b|JavaScript heap out of memory|\bEMFILE\b|\bexit 137\b|^Killed$|Cannot connect to the Docker daemon|No such container/im;
export type Verdict = {
  ok: boolean;
  gates: Gate[];
  /** The sandbox failed, not the fix. Never counts as a failed attempt. */
  infra: boolean;
};

const RUNS = 5;
const same = (a: TestId, b: TestId) =>
  a.ws === b.ws && a.file === b.file && a.name === b.name;

export class InfraError extends Error {}

/** One run of test files. No result at all is a sandbox problem, not a failing test. */
export async function runTests(
  ws: Workspace,
  dir: string,
  files: string[] = [],
) {
  for (let i = 0; ; i++) {
    const r = await ws.tests(dir, files);
    if (r.cases.length > 0)
      return r.cases.map((c) => ({
        ws: dir,
        file: c.file,
        name: c.name,
        failed: c.failed,
        message: c.message,
      }));
    if (i === 1)
      throw new InfraError(
        `no test results from ${dir}: ${r.output.slice(-300)}`,
      );
  }
}

const shell = (ws: Workspace, script: string, args: string[], ms: number) =>
  ws.exec(["sh", "-c", `cd ${ws.root} && ${script}`, "sh", ...args], "", ms);

export async function typecheck(ws: Workspace): Promise<string | null> {
  const r = await shell(ws, "npm run typecheck 2>&1", [], 120_000);
  if (r.code === null || r.code === 124)
    throw new InfraError(`the type checker did not finish (exit ${r.code})`);
  if (r.code === 0) return null;
  const ls = await ws.exec(["git", "-C", ws.root, "ls-files"]);
  const repoFiles =
    ls.code === 0
      ? ls.stdout
          .split(/\r?\n/)
          .map((f) => f.trim())
          .filter(Boolean)
      : [];
  return formatTypeErrors(r.stdout, repoFiles);
}

/** The cap on the type checker's text an agent reads. Every file is always named, even past it. */
const TYPE_ERRORS_CHARS = 8000;
const TS_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/**
 * Resolves paths printed by `tsc` (often relative to a subpackage, such as `src/modules/...`) to
 * full paths from the repository root (`apps/api/src/modules/...`) using `git ls-files`.
 */
function repoPathLookup(repoFiles: readonly string[]) {
  const exact = new Set(repoFiles);
  const bySuffix = new Map<string, string[]>();
  for (const f of repoFiles) {
    for (let i = f.indexOf("/"); i !== -1; i = f.indexOf("/", i + 1)) {
      const sub = f.slice(i + 1);
      const list = bySuffix.get(sub);
      if (list) list.push(f);
      else bySuffix.set(sub, [f]);
    }
  }
  return (raw: string, pkg: string): string => {
    const clean = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    const tail = clean.replace(/^(?:\.\.\/)+/, "");
    if (pkg !== "." && exact.has(`${pkg}/${clean}`)) return `${pkg}/${clean}`;
    if (exact.has(clean)) return clean;
    if (exact.has(tail)) return tail;
    const matches = bySuffix.get(tail) ?? bySuffix.get(clean);
    if (matches?.length === 1) return matches[0] as string;
    if (matches && matches.length > 1) {
      if (pkg !== ".") {
        const inPkg = matches.find((m) => m.startsWith(`${pkg}/`));
        if (inPkg) return inPkg;
      }
      return matches[0] as string;
    }
    return pkg === "." || clean.startsWith(`${pkg}/`)
      ? clean
      : `${pkg}/${clean}`;
  };
}

/**
 * The type checker's output, grouped by file, every file named with its path from the repository
 * root (looked up in `git ls-files` instead of trusting output order). The same error printed
 * twice (a package and the root project both check it) is kept once.
 */
export function formatTypeErrors(
  output: string,
  repoFiles: readonly string[] = [],
): string {
  const byFile = new Map<string, string[]>();
  const seen = new Set<string>();
  const resolvePath = repoPathLookup(repoFiles);
  let pkg = ".";
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    const header = /^== (.+)$/.exec(line);
    if (header) {
      pkg = (header[1] as string).trim();
      continue;
    }
    const m = TS_LINE.exec(line);
    if (!m) continue;
    const [, file, row, col, code, message] = m as unknown as string[];
    const full = resolvePath(file, pkg);
    const key = `${full}:${row}:${col}:${code}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = byFile.get(full) ?? [];
    list.push(`  ${row}:${col} ${code} ${message}`);
    byFile.set(full, list);
  }
  if (!byFile.size) {
    const lines = output.split("\n").filter((l) => l.trim());
    return lines.slice(-30).join("\n").slice(-TYPE_ERRORS_CHARS);
  }
  const total = [...byFile.values()].reduce((n, l) => n + l.length, 0);
  const head = `${total} type errors in ${byFile.size} files: ${[...byFile.keys()].join(", ")}`;
  let text = head;
  for (const [file, list] of byFile) {
    const block = `\n${file} (${list.length} errors):\n${list.join("\n")}`;
    if (text.length + block.length > TYPE_ERRORS_CHARS) {
      text += `\n${file} (${list.length} errors, not shown: run run_typecheck to see them)`;
      continue;
    }
    text += block;
  }
  return text;
}

/** Each file with type errors and its count, read back from formatTypeErrors' text. */
export function typeErrorCounts(text: string | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of (text ?? "").matchAll(/^(\S.*?) \((\d+) errors/gm))
    counts.set(m[1] as string, Number(m[2]));
  return counts;
}

/**
 * Error codes that only a parse error gives (a missing bracket, an unterminated string): fixing
 * them needs no diagnosis, only careful edits.
 */
const PARSE_CODES = new Set([
  "TS1002",
  "TS1003",
  "TS1005",
  "TS1009",
  "TS1010",
  "TS1011",
  "TS1012",
  "TS1068",
  "TS1109",
  "TS1110",
  "TS1126",
  "TS1127",
  "TS1128",
  "TS1131",
  "TS1134",
  "TS1135",
  "TS1136",
  "TS1137",
  "TS1138",
  "TS1144",
  "TS1160",
  "TS1161",
  "TS1434",
]);

/** True when every type error is a parse error. */
export function syntaxOnly(text: string | null): boolean {
  const codes = [...(text ?? "").matchAll(/^\s+\d+:\d+ (TS\d+) /gm)].map(
    (m) => m[1] as string,
  );
  return codes.length > 0 && codes.every((c) => PARSE_CODES.has(c));
}

/** Lets the formatter fix style in the files the agent changed. No model is spent on it. */
export async function tidy(ws: Workspace, files: string[]): Promise<void> {
  if (files.length)
    await shell(
      ws,
      'npx --no-install biome format --write "$@"',
      files,
      60_000,
    );
}

/** Whether Biome would leave this file as it is (it is already formatted). */
export async function isFormatted(
  ws: Workspace,
  file: string,
): Promise<boolean> {
  const r = await shell(
    ws,
    'npx --no-install biome format "$1" >/dev/null 2>&1',
    [file],
    60_000,
  );
  return r.code === 0;
}

/** Errors and warnings Biome reports, read from its "Found N errors." lines. */
const biomeProblems = (output: string) =>
  [...output.matchAll(/Found (\d+) (?:error|warning)/g)].reduce(
    (n, m) => n + Number(m[1]),
    0,
  );

/** The 12 checks, in the order a reader sees them, plus the guardrails around them. */
export type Group = "guard" | "security" | "quality" | "tests" | "performance";

/** A check that finds a problem but does not block the fix (shown with a warning). */
export type ServiceGates = (files: string[], patch: string) => Promise<Gate[]>;

const SOURCE_ONLY =
  "the fix may only change source files, so no dependency, Dockerfile or config file changed (enforced by the rules)";

export type TestProgress = {
  before: number;
  after: number;
  fixed: string[];
  remaining: Failing[];
};

async function baselineProblem(
  ws: Workspace,
  baseline: Baseline,
): Promise<string | null> {
  for (const dir of baseline.workspaces) {
    const cases = await runTests(ws, dir);
    const before = baseline.passing.filter((t) => t.ws === dir);
    const gone = before.filter((t) => !cases.some((c) => same(c, t)));
    if (gone.length)
      return `${gone.length} tests disappeared, such as "${gone[0]?.name}"`;
    const broke = before.filter((t) =>
      cases.some((c) => c.failed && same(c, t)),
    );
    if (!broke.length) continue;
    // Once more, alone: a test that passes now was noise, not this patch.
    const again = await runTests(ws, dir, [
      ...new Set(broke.map((t) => t.file)),
    ]);
    const real = again.filter((c) => c.failed && broke.some((t) => same(c, t)));
    if (real.length)
      return `broke "${real[0]?.name}": ${real[0]?.message.slice(0, 500)}`;
  }
  return null;
}

/**
 * Checks whether an already-applied, type-clean patch strictly reduced the failing contract tests
 * (2 of 2 confirmation on fixed tests) while breaking 0 passing baseline tests.
 */
export async function measureTestProgress(
  ws: Workspace,
  before: Failing[],
  baseline: Baseline,
): Promise<TestProgress | null> {
  if (before.length <= 1) return null;
  const keyOf = (t: TestId) => `${t.ws}|${t.file}|${t.name}`;
  const remaining = new Map<string, Failing>();
  const dirs = [...new Set(before.map((t) => t.ws))];
  for (let run = 1; run <= 2; run++) {
    for (const dir of dirs) {
      const checkList =
        run === 1
          ? before.filter((t) => t.ws === dir)
          : before.filter((t) => t.ws === dir && !remaining.has(keyOf(t)));
      if (!checkList.length) continue;
      const cases = await runTests(ws, dir, [
        ...new Set(checkList.map((t) => t.file)),
      ]);
      for (const t of checkList) {
        const c = cases.find((x) => same(x, t));
        if (!c) return null;
        if (c.failed) remaining.set(keyOf(t), { ...t, message: c.message });
      }
    }
    if (remaining.size >= before.length) return null;
  }
  if (remaining.size === 0 || remaining.size >= before.length) return null;
  if ((await baselineProblem(ws, baseline)) !== null) return null;
  const left = before
    .map((t) => remaining.get(keyOf(t)))
    .filter((t): t is Failing => Boolean(t));
  const fixed = before
    .filter((t) => !remaining.has(keyOf(t)))
    .map((t) => t.name);
  return { before: before.length, after: left.length, fixed, remaining: left };
}

/**
 * Verifies a partial patch from an attempt that gave up early: applies to a fresh copy, checks
 * rules, secrets, SAST and TypeScript (0 type errors), then measures strict test progress.
 */
export async function verifyPartialPatch(
  fresh: Workspace,
  patch: string,
  before: Failing[],
  baseline: Baseline,
): Promise<TestProgress | null> {
  if (before.length <= 1) return null;
  const facts = inspectPatch(patch);
  if (facts.problems.length > 0) return null;
  const applied = await fresh.exec(
    ["git", "-C", fresh.root, "apply", "--whitespace=nowarn", "-"],
    patch,
  );
  if (applied.code !== 0) return null;
  const leaks = await fresh.exec(
    ["gitleaks", "stdin", "--no-banner", "--redact"],
    patch,
  );
  if (leaks.code !== 0) return null;
  const sast = await shell(
    fresh,
    'HOME=/tmp semgrep scan --config /opt/rules/registry --config /opt/rules/rox --error --metrics off --disable-version-check --quiet "$@" 2>&1',
    facts.files,
    180_000,
  );
  if (sast.code !== 0) return null;
  if ((await typecheck(fresh)) !== null) return null;
  return measureTestProgress(fresh, before, baseline);
}

export async function verify(
  fresh: Workspace,
  patch: string,
  contract: Contract,
  baseline: Baseline,
  onGate: (g: Gate) => Promise<unknown> = async () => {},
  services?: ServiceGates,
): Promise<Verdict> {
  const gates: Gate[] = [];
  const record = async (g: Gate) => {
    gates.push(g);
    await onGate(g);
    if (!g.ok && g.group !== "guard" && (g.env || ENVIRONMENT.test(g.detail)))
      throw new InfraError(
        `${g.name} could not run (the sandbox failed, not the fix): ${g.detail.slice(-300)}`,
      );
    return g.ok;
  };
  const gate = async (
    name: string,
    group: Group,
    check: () => Promise<string | null> | string | null,
  ) => {
    const t0 = Date.now();
    const problem = await check();
    return record({
      name,
      group,
      ok: problem === null,
      detail: problem ?? "",
      ms: Date.now() - t0,
    });
  };
  const skip = (name: string, group: Group, why: string) =>
    record({ name, group, ok: true, detail: "", ms: 0, skipped: why });
  const facts = inspectPatch(patch);
  let buildNote = "";
  const done = (infra = false): Verdict => ({
    ok: !infra && gates.length > 0 && gates.every((g) => g.ok),
    gates,
    infra,
  });

  const steps: (() => Promise<boolean>)[] = [
    // Cheapest first; the first failure stops it, the rest would only be noise.
    () => gate("rules", "guard", () => facts.problems.join("; ") || null),
    () =>
      gate("applies cleanly", "guard", async () => {
        const r = await fresh.exec(
          ["git", "-C", fresh.root, "apply", "--whitespace=nowarn", "-"],
          patch,
        );
        return r.code === 0 ? null : r.stderr.slice(0, 300);
      }),
    () =>
      gate("Gitleaks (secrets)", "security", async () => {
        const r = await fresh.exec(
          ["gitleaks", "stdin", "--no-banner", "--redact"],
          patch,
        );
        if (r.code === 0) return null;
        if (r.code === 1) return "the patch contains something like a secret";
        throw new InfraError(
          `gitleaks exit ${r.code}: ${r.stderr.slice(-200)}`,
        );
      }),
    () =>
      gate("Semgrep (SAST)", "security", async () => {
        const r = await shell(
          fresh,
          'HOME=/tmp semgrep scan --config /opt/rules/registry --config /opt/rules/rox --error --metrics off --disable-version-check --quiet "$@" 2>&1',
          facts.files,
          180_000,
        );
        if (r.code === 0) return null;
        if (r.code === 1) return r.stdout.slice(-800);
        throw new InfraError(`semgrep exit ${r.code}: ${r.stdout.slice(-200)}`);
      }),
    () => skip("OSV-Scanner (dependencies)", "security", SOURCE_ONLY),
    () => skip("Trivy (filesystem and IaC)", "security", SOURCE_ONLY),
    () => gate("TypeScript", "quality", () => typecheck(fresh)),
    () =>
      gate(`failing tests pass ${RUNS} of ${RUNS}`, "tests", async () => {
        const dirs = [...new Set(contract.tests.map((t) => t.ws))];
        for (let i = 1; i <= RUNS; i++)
          for (const dir of dirs) {
            const mine = contract.tests.filter((t) => t.ws === dir);
            const cases = await runTests(fresh, dir, [
              ...new Set(mine.map((t) => t.file)),
            ]);
            for (const t of mine) {
              const c = cases.find((x) => same(x, t));
              if (!c) return `"${t.name}" no longer exists (run ${i})`;
              if (c.failed)
                return `"${t.name}" still fails (run ${i} of ${RUNS}): ${c.message.slice(0, 500)}`;
            }
          }
        return null;
      }),
    () =>
      gate("nothing else broke", "tests", () =>
        baselineProblem(fresh, baseline),
      ),
    () =>
      gate("Lint + format (Biome)", "quality", async () => {
        const check = () =>
          shell(
            fresh,
            'for f in "$@"; do [ -f "$f" ] && set -- "$@" "$f"; shift; done; [ $# -eq 0 ] && exit 0; npx --no-install biome check "$@" 2>&1',
            facts.files,
            60_000,
          );
        const r = await check();
        if (r.code === 0) return null;
        // A file that already had problems before the patch is judged by what the patch added:
        // the same files at the base, through a stash that is always put back.
        const after = biomeProblems(r.stdout);
        await fresh.exec(["git", "-C", fresh.root, "stash", "-q"]);
        let before = 0;
        try {
          before = biomeProblems((await check()).stdout);
        } finally {
          await fresh.exec(["git", "-C", fresh.root, "stash", "pop", "-q"]);
        }
        return after > before
          ? `the patch adds Biome problems (${before} before, ${after} after): ${r.stdout.slice(-600)}`
          : null;
      }),
    async () => {
      const ok = await gate("Production build", "quality", async () => {
        // A build can fail from machine load alone (seen once here), so it gets a second try.
        for (let i = 1; ; i++) {
          const r = await shell(
            fresh,
            "env -u NODE_ENV NEXT_TELEMETRY_DISABLED=1 npm run build 2>&1",
            [],
            240_000,
          );
          if (r.code === 0) return null;
          if (i < 2) {
            buildNote = `passed on the second try; the first failed with exit ${r.code}: ${r.stdout.slice(-1200)}`;
            continue;
          }
          if (r.code === null || r.code === 124)
            throw new InfraError("the build did not finish");
          return `exit ${r.code}: ${r.stdout.slice(-800)}`;
        }
      });
      const last = gates.at(-1);
      if (ok && buildNote && last) last.detail = buildNote;
      return ok;
    },
    // k6, the comparison with the code before the fix, Toxiproxy and Schemathesis.
    async () => {
      const found = services
        ? await services(facts.files, patch)
        : [
            "k6 (smoke and load)",
            "Performance against the base",
            "Toxiproxy (network faults)",
            "Schemathesis (API fuzzing)",
          ].map(
            (name): Gate => ({
              name,
              group: "performance",
              ok: true,
              detail: "",
              ms: 0,
              skipped: "no way to run the app was given",
            }),
          );
      let ok = true;
      for (const g of found) ok = (await record(g)) && ok;
      return ok;
    },
  ];

  try {
    for (const step of steps) if (!(await step())) return done();
    return done();
  } catch (error) {
    if (!(error instanceof InfraError)) throw error;
    await gate("sandbox", "guard", () => error.message);
    return done(true);
  }
}
