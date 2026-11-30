// runs_details: the full record of one pipeline run, for "explain this run". Read-only. It joins
// what the pipeline stored in run_events.data (diagnosis, investigator findings, fix attempts and
// their patches, verify gates, checks, the judge, the security hunt, the pull request, the ending)
// and, for Semgrep, the findings file the check left in the run's folder. Each section says when
// the run has nothing for it, so the model never fills a gap.
import { z } from "zod";
import type { RunEventRow } from "../store/sessions";
import { defineTool } from "./define";
import {
  capJson,
  cut,
  HIGH_SIGNAL_KINDS,
  patchFiles,
  readRunReport,
  semgrepFindings,
} from "./run-data";
import { describeRun, resolveRun } from "./runs";
import { githubTarget } from "./shared";
import type { ToolContext } from "./types";

/** Under the runner's 12,000-character cut, so the result is never chopped mid-JSON. */
const BUDGET_CHARS = 11_000;
const SECURITY_CHECKS = new Set(["gitleaks", "semgrep", "osv", "trivy"]);

type Data = Record<string, unknown>;
const dataOf = (e: RunEventRow): Data => (e.data ?? {}) as Data;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

async function buildRecord(events: RunEventRow[], runId: string) {
  const of = (...kinds: string[]) =>
    events.filter((e) => kinds.includes(e.kind));
  const last = (kind: string) => of(kind).at(-1);

  // What started it.
  const incident = of("incident", "incident.facts", "evidence.cause").map(
    (e) => ({
      kind: e.kind,
      title: cut(e.title, 300),
      ...(e.data ? { data: capJson(e.data, 700) } : {}),
    }),
  );
  const triage = last("triage.done");

  // Why: the Investigator (fix runs) and the diagnosis (incident runs that ended without a fix).
  const f = last("findings");
  const fd = f ? dataOf(f) : null;
  const investigator = fd
    ? {
        outcome: fd.outcome ?? null,
        cause: cut(fd.cause, 700),
        plan: cut(fd.plan, 500),
        evidenceCheckedInCode: arr(fd.evidence).slice(0, 4),
        quotesRejectedAsNotInCode: arr(fd.rejectedQuotes).length,
      }
    : null;
  const d = last("diagnosis");
  const dd = d ? dataOf(d) : null;
  const diagnosis = dd
    ? {
        what: cut(dd.what, 400),
        why: cut(dd.why, 600),
        where: cut(dd.where, 300),
        kind: dd.kind ?? null,
        confidence: dd.confidence ?? null,
        howToFix: arr(dd.howToFix).map((s) => cut(s, 300)),
        claims: arr(dd.claims)
          .slice(0, 8)
          .map((c) => ({
            text: cut((c as Data).text, 300),
            evidence: arr((c as Data).evidence),
          })),
        evidence: arr(dd.evidence)
          .slice(0, 12)
          .map((e) => ({
            id: (e as Data).id,
            title: cut((e as Data).title, 200),
          })),
      }
    : null;

  // What changed: each fix attempt, its files and lines; the last one with a patch excerpt.
  const attemptEvents = of("attempt");
  const attempts = attemptEvents.map((e, i) => {
    const patch = str(dataOf(e).patch) ?? "";
    return {
      seq: e.seq,
      title: cut(e.title, 200),
      summary: cut(dataOf(e).summary, 500),
      files: patchFiles(patch),
      ...(i === attemptEvents.length - 1 && patch
        ? { patchExcerpt: cut(patch, 1_800) }
        : {}),
    };
  });

  // Was it proven: verify gates, type check, the judge.
  const gates = of("gate").map((e) => ({
    name: cut(e.title, 120),
    status: e.status,
    ...(str(dataOf(e).detail) ? { detail: cut(dataOf(e).detail, 500) } : {}),
  }));
  const typecheck = of("typecheck").map((e) => ({
    title: cut(e.title, 160),
    status: e.status,
    ...(str(dataOf(e).detail) ? { detail: cut(dataOf(e).detail, 400) } : {}),
  }));
  const judge = of("review").map((e) => ({
    verdict: e.status === "pass" ? "accepted" : "rejected",
    reason: cut(e.title, 400),
  }));

  // Checks on the change. Semgrep gets its findings file: rule, file, line, message.
  const checks: Data[] = [];
  for (const e of of("check.finished")) {
    const data = dataOf(e);
    const entry: Data = {
      check: e.step,
      title: cut(e.title, 80),
      status: e.status,
      summary: cut(data.summary, 400),
      ...(data.counts ? { counts: data.counts } : {}),
      security: SECURITY_CHECKS.has(e.step),
    };
    if (e.step === "semgrep") {
      const found = await semgrepFindings(runId, data.reports);
      entry.findings =
        found ??
        "The findings file is not on this machine; the summary above lists the first findings (rule in file:line).";
    }
    checks.push(entry);
  }

  // The security hunt over the changed code.
  const huntFile = (await readRunReport(runId, "agent2/findings.json")) as
    | Data[]
    | null;
  const huntEnd = last("hunt.finished");
  const hunt =
    huntEnd || of("hunt.verdict").length
      ? {
          result: huntEnd ? cut(huntEnd.title, 300) : null,
          verdicts: of("hunt.verdict").map((e) => ({
            title: cut(e.title, 200),
            reason: cut(dataOf(e).reason, 300),
          })),
          ...(Array.isArray(huntFile)
            ? {
                findings: huntFile.slice(0, 5).map((r) => ({
                  verdict: r.verdict,
                  title: cut(r.title, 200),
                  rootCause: cut(r.root_cause ?? r.claimed_root_cause, 400),
                  severity:
                    (r.severity as Data | undefined)?.overall_severity ?? null,
                  fix: cut((r.remediation as Data | undefined)?.strategy, 300),
                  evidence: capJson(arr(r.evidence).slice(0, 2), 500),
                })),
              }
            : {}),
        }
      : null;

  const injections = of("security.injection_flagged").map((e) => ({
    title: cut(e.title, 300),
    ...(e.data ? { data: capJson(e.data, 400) } : {}),
  }));

  const prEvent = last("pr.opened");
  const opened = prEvent ? capJson(prEvent.data ?? {}, 500) : null;
  const end = last("agent.finished");
  const ending = end
    ? {
        title: cut(end.title, 400),
        status: end.status,
        data: capJson(
          (({ injections: _i, ...rest }) => rest)(dataOf(end)),
          700,
        ),
      }
    : null;

  return {
    trigger: {
      incident,
      ...(triage
        ? {
            failingTests: capJson(triage.data ?? {}, 600),
            triage: triage.title,
          }
        : {}),
    },
    rootCause: { investigator, diagnosis },
    changes: attempts,
    proof: { gates, typecheck, judge },
    checks,
    securityHunt: hunt,
    injectionsFlagged: injections,
    pullRequest: opened,
    ending,
  };
}

type Record_ = Awaited<ReturnType<typeof buildRecord>>;

/** Drops the bulkiest parts first until the record fits the model's budget. */
function fit(record: Record_): Record_ {
  const size = () => JSON.stringify(record).length;
  if (size() <= BUDGET_CHARS) return record;
  for (const a of record.changes)
    delete (a as { patchExcerpt?: string }).patchExcerpt;
  if (size() <= BUDGET_CHARS) return record;
  record.trigger.incident = record.trigger.incident.slice(-2);
  record.checks = record.checks.filter(
    (c) => c.security || c.status === "fail" || c.status === "error",
  );
  if (size() <= BUDGET_CHARS) return record;
  record.changes = record.changes.slice(-2);
  record.proof.gates = record.proof.gates.filter((g) => g.status !== "pass");
  if (size() <= BUDGET_CHARS) return record;
  if (record.securityHunt?.findings)
    record.securityHunt.findings = record.securityHunt.findings.slice(0, 2);
  return record;
}

/** Plain words for what the run has no record of, so the answer says so instead of guessing. */
function gapsOf(r: Record_, live: boolean): string[] {
  const gaps: string[] = [];
  if (live) gaps.push("The run is still going: this is the record so far.");
  if (!r.rootCause.investigator && !r.rootCause.diagnosis)
    gaps.push(
      "No root cause was recorded: the run did not reach the Investigator or the diagnosis (only incident runs that end without a fix get a diagnosis).",
    );
  if (!r.changes.length)
    gaps.push("No fix attempt was made, so no file was changed.");
  if (!r.checks.length)
    gaps.push("No pipeline checks (Semgrep, tests, ...) ran in this run.");
  if (!r.checks.some((c) => c.check === "semgrep"))
    gaps.push("Semgrep did not run as a check in this run.");
  if (!r.pullRequest) gaps.push("No pull request was opened.");
  return gaps;
}

/** The pull request's state on GitHub right now, or null if GitHub cannot be asked. */
async function livePullRequest(
  url: string,
  ctx: ToolContext,
): Promise<{
  state: "open" | "merged" | "closed";
  mergedAt: string | null;
} | null> {
  const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
  if (!number) return null;
  try {
    const { client, target } = await githubTarget(ctx);
    const pr = (await client.listPulls(target, 100)).find(
      (p) => p.number === number,
    );
    return pr ? { state: pr.state, mergedAt: pr.mergedAt } : null;
  } catch {
    return null; // GitHub not connected or down: the run's own record is used
  }
}

export const runsDetails = defineTool({
  name: "runs_details",
  group: "runs",
  description:
    "The FULL record of one pipeline run, to explain it in depth: what triggered it, the root cause (the Investigator's cause with code lines checked against the files, and for incidents the diagnosis with what, why, where, cited claims and evidence, and howToFix steps), " +
    "every fix attempt with the files and line ranges it changed (and the last patch), the verify gates, type check and the judge's verdict, every check with its result (Semgrep with rule, file, line and message), the security hunt, any prompt injection flagged, the pull request and how the run ended. " +
    "Use it when the user asks to explain a run, why it failed or gave up, what it fixed, which file had the issue, or what to do next. Pass a runId, or 'latest' for the newest finished run. " +
    "Quote its facts exactly; `gaps` lists what the run has no record of: say that instead of guessing. For a quick status or the list of steps use runs_get; to find a run use runs_query.",
  input: z.object({
    run: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "A runId exactly as runs_query returned it, or 'latest' (the default: newest finished run), or 'live'. Never a made-up id.",
      ),
    pr: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "A pull request number: explains the newest run about it, when you have no runId.",
      ),
  }),
  risk: "read",
  timeoutMs: 15_000,
  title: (i) =>
    i.run === "latest" ? "Read the latest run in full" : "Read the run in full",
  async run(input, ctx) {
    const run = await resolveRun(input.run ?? "latest", ctx, true, input.pr);
    const events = await ctx.store.listRunEventsOfKinds(
      ctx.userId,
      run.runId,
      HIGH_SIGNAL_KINDS,
    );
    const live = run.status === "running" || run.status === "paused";
    const [record, now] = await Promise.all([
      buildRecord(events, run.runId).then(fit),
      run.prUrl ? livePullRequest(run.prUrl, ctx) : null,
    ]);
    const described = describeRun(run, ctx.timeZone);
    // Where the pull request stands NOW. The run only records a merge Rox did itself; a person
    // merging on GitHub is only known from GitHub.
    const mergedAt =
      now?.mergedAt ?? (run.prMergedAt ? run.prMergedAt.toISOString() : null);
    if (mergedAt && described.result === "pr_opened")
      described.resultLabel = "Fixed, pull request opened and already merged";
    return {
      run: described,
      ...record,
      pullRequestNow: run.prUrl
        ? {
            url: run.prUrl,
            state: mergedAt ? "merged" : (now?.state ?? "unknown"),
            mergedAt,
            checkedOnGitHub: Boolean(now),
          }
        : null,
      gaps: gapsOf(record, live),
    };
  },
  summarize(output) {
    const o = output as {
      run: { resultLabel: string; title: string | null };
      changes: unknown[];
      checks: unknown[];
    };
    return `${o.run.resultLabel}${o.run.title ? ` · ${o.run.title}` : ""} · ${o.changes.length} fix attempt${o.changes.length === 1 ? "" : "s"}, ${o.checks.length} check${o.checks.length === 1 ? "" : "s"}`;
  },
});
