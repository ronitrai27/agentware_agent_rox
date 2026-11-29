// Helpers for reading what the pipeline stored about a run: the payloads in run_events.data and,
// for Semgrep, the report file the check left in the run's folder. Everything here is data written
// by the pipeline (already redacted there); it is cut to size and redacted again before the model
// reads it.
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { redactValue } from "../redact";

/** Event kinds whose payload says what a run found, decided or changed. */
export const HIGH_SIGNAL_KINDS = [
  "incident",
  "incident.facts",
  "incident.triage",
  "evidence.cause",
  "triage.done",
  "findings",
  "diagnosis",
  "attempt",
  "typecheck",
  "gate",
  "review",
  "check.finished",
  "hunt.verdict",
  "hunt.finished",
  "security.injection_flagged",
  "pr.opened",
  "agent.finished",
] as const;

/** JSON cut to `max` characters, with a note when it was cut. */
export function capJson(value: unknown, max: number): unknown {
  const safe = redactValue(value);
  const json = JSON.stringify(safe);
  if (json === undefined || json.length <= max) return safe;
  return `${json.slice(0, max)}… [cut: ${json.length} characters]`;
}

export const cut = (text: unknown, max: number): string => {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  return s.length <= max ? s : `${s.slice(0, max)}…`;
};

/** The files a unified diff touches, with the changed line ranges and +/- counts. */
export function patchFiles(patch: string): {
  path: string;
  lines: string[];
  added: number;
  removed: number;
}[] {
  const files: {
    path: string;
    lines: string[];
    added: number;
    removed: number;
  }[] = [];
  let cur: (typeof files)[number] | null = null;
  for (const line of patch.split("\n")) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) {
      cur = { path: head[2] as string, lines: [], added: 0, removed: 0 };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const start = Number(hunk[1]);
      const n = Number(hunk[2] ?? 1);
      cur.lines.push(n > 1 ? `${start}-${start + n - 1}` : String(start));
    } else if (line.startsWith("+") && !line.startsWith("+++")) cur.added++;
    else if (line.startsWith("-") && !line.startsWith("---")) cur.removed++;
  }
  return files;
}

/** Where the pipeline keeps each run's report files (pipeline/runs/<runId>/). */
function runsDir(): string | null {
  const fromEnv = process.env.ROX_RUNS_DIR?.trim();
  const candidates = [
    ...(fromEnv ? [fromEnv] : []),
    path.resolve(process.cwd(), "pipeline", "runs"),
    path.resolve(process.cwd(), "..", "pipeline", "runs"),
  ];
  return candidates.find((d) => existsSync(d)) ?? null;
}

/**
 * A report file of one run, parsed as JSON, or null. The run id comes from the database (already
 * limited to this user) and the path must stay inside that run's folder.
 */
export async function readRunReport(
  runId: string,
  file: string,
): Promise<unknown | null> {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(runId)) return null;
  const root = runsDir();
  if (!root) return null;
  const dir = path.resolve(root, runId);
  const full = path.resolve(dir, file);
  if (!full.startsWith(dir + path.sep)) return null;
  try {
    if (statSync(full).size > 3_000_000) return null;
    return JSON.parse(await readFile(full, "utf8"));
  } catch {
    return null;
  }
}

type SemgrepResult = {
  check_id?: string;
  path?: string;
  start?: { line?: number };
  end?: { line?: number };
  extra?: { message?: string; severity?: string; lines?: string };
};

/** Semgrep's findings from a run's head.json: rule, file, line, message. */
export async function semgrepFindings(
  runId: string,
  reports: unknown,
): Promise<
  | {
      rule: string;
      file: string;
      line: number | null;
      severity: string | null;
      message: string;
      code: string;
    }[]
  | null
> {
  const files = Array.isArray(reports) ? (reports as unknown[]) : [];
  const head = files.find(
    (f): f is string => typeof f === "string" && /(^|\/)head\.json$/.test(f),
  );
  if (!head) return null;
  const json = (await readRunReport(runId, head)) as {
    results?: SemgrepResult[];
  } | null;
  if (!json?.results) return null;
  return json.results.slice(0, 15).map((r) => ({
    rule: String(r.check_id ?? "unknown"),
    file: String(r.path ?? "unknown").replace(/^\/src\//, ""),
    line: typeof r.start?.line === "number" ? r.start.line : null,
    severity: r.extra?.severity ?? null,
    message: cut(r.extra?.message, 300),
    code: cut(r.extra?.lines?.trim(), 200),
  }));
}
