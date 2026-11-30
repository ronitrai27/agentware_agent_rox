// Rox Lab activities. Each one is a step Temporal can retry on another worker. They heartbeat
// every 5 seconds, so a dead worker is noticed within the heartbeat timeout and a cancel
// reaches the sandbox.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  betterstackFromEnv,
  getIncident,
} from "../../agent/src/integrations/betterstack";
import {
  incidentFacts,
  issuesInWindow,
  sentryFromEnv,
} from "../../agent/src/integrations/sentry";
import { analyzeStep, type GateStep, gateStep } from "../agent/analyze";
import { CASES } from "../agent/cases";
import {
  loadAnalysis,
  outgoingCalls,
  type Plan2Item,
  planChecks2,
} from "../agent/check-plan";
import { checkpoints } from "../agent/checkpoints";
import { runCheck2 } from "../agent/checks2";
import type {
  Evidence,
  Incident,
  IncidentSource,
  Publisher,
} from "../agent/graph";
import { type HuntResult, runHunt } from "../agent/hunt";
import { REPO, startCase } from "../agent/lab-run";
import {
  type ReportTarget,
  sendMergeApprovalRequest,
  sendRunNote,
} from "../agent/notify";
import { commitFiles, filesFrom, openPullRequest } from "../agent/publish";
import { type FixResult, runFix } from "../agent/run";
import { serviceGates } from "../agent/service-gates";
import { BudgetError } from "../agent/spend";
import { Workspace } from "../agent/workspace";
import {
  type CheckResult,
  type Installed,
  install,
  type PlanItem,
  planChecks,
  type RunInput,
  runCheck,
} from "../src/checks";
import {
  DEMO_REPO,
  DEMO_SCENARIOS,
  demoScenario,
  isDemoRepo,
  prepareDemoCommits,
} from "../src/demo";
import { destroyRun, ensureVolume } from "../src/docker";
import { cacheDir, runDir } from "../src/env";
import { emit, readEvents } from "../src/events";
import {
  appApi,
  commitSha,
  mergePullRequest,
  readToken,
  writeToken,
} from "../src/github";
import {
  finishRun,
  markMerged,
  type RunOrigin,
  recordSettings,
  setRunOutcome,
  setRunStatus,
  startRun,
} from "../src/runs";
import {
  dayLeftUsd,
  type RunSettings,
  runModels,
  runSettings,
  SettingsError,
} from "../src/settings";
import {
  changedFiles,
  checkout,
  type Facts,
  fixturesDir,
  loadVolume,
  readFacts,
  volumes,
} from "../src/source";

export type LabInput = RunInput & {
  workflowId: string;
  title: string | null;
  /** Who and what started the run; recorded in the runs table. */
  origin?: RunOrigin;
  /** The user's settings for this run (model, budget, time limit, PR action). Never a key. */
  settings?: RunSettings;
};

function beating<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctx = Context.current();
  ctx.heartbeat();
  const timer = setInterval(() => ctx.heartbeat(), 5000);
  return work(ctx.cancellationSignal).finally(() => clearInterval(timer));
}

const attempt = () => Context.current().info.attempt;

/**
 * The user's settings for this run: their model, day budget, time limit and PR action. A missing
 * choice is not retried: it fails the run at once with what to set.
 */
export async function labSettings(userId: string | null): Promise<RunSettings> {
  try {
    return await runSettings(userId);
  } catch (error) {
    if (error instanceof SettingsError)
      throw ApplicationFailure.nonRetryable(error.message, "SettingsError");
    throw error;
  }
}

export async function labPrepare(
  input: LabInput,
): Promise<{ plan: PlanItem[]; facts: Facts }> {
  return beating(async () => {
    const started = Date.now();
    await startRun({
      run: input.run,
      workflowId: input.workflowId,
      origin: input.origin ?? { source: "cli", invokedBy: "cli" },
      repo: input.repo,
      pr: input.pr ?? null,
      head: input.head,
      base: input.base ?? null,
      title: input.title,
    });
    if (input.settings)
      await recordSettings(input.run, {
        modelId: input.settings.modelId,
        prAction: input.settings.prAction,
        dayBudgetUsd: input.settings.dayBudgetUsd,
        leftUsd: await dayLeftUsd(input.settings.userId),
      });
    await emit(input.run, {
      step: "run",
      kind: "run.started",
      title: input.pr
        ? `PR #${input.pr}${input.title ? ` "${input.title}"` : ""} at ${input.head.slice(0, 7)}`
        : `Commit ${input.head.slice(0, 7)}`,
      status: "running",
      attempt: attempt(),
      data: {
        workflowId: input.workflowId,
        repo: input.repo,
        head: input.head,
        base: input.base,
      },
    });
    await emit(input.run, {
      step: "prepare",
      kind: "step.started",
      title: "Getting the code",
      status: "running",
      attempt: attempt(),
    });
    const dir = await checkout(input.repo, input.head, input.base, input.run);
    const v = volumes(input.run);
    await loadVolume(dir, v.src, input.run);
    const fixtures = fixturesDir(input.repo);
    if (existsSync(fixtures)) await loadVolume(fixtures, v.fixtures, input.run);
    else await ensureVolume(v.fixtures, input.run);
    for (const name of [v.work, v.base, v.out])
      await ensureVolume(name, input.run);
    await ensureVolume(v.npmCache);
    const changed = await changedFiles(dir, input.base, input.head);
    const facts = await readFacts(dir, input.repo, changed);
    const plan = planChecks(
      facts,
      Boolean(input.base),
      input.profile ?? "fast",
    );
    await emit(input.run, {
      step: "prepare",
      kind: "step.finished",
      title: "Code ready in the sandbox",
      status: "pass",
      ms: Date.now() - started,
      data: {
        facts,
        plan: plan.map((p) => ({
          id: p.id,
          title: p.title,
          area: p.area,
          applies: p.applies,
          why: p.why,
        })),
      },
    });
    return { plan, facts };
  });
}

export async function labInstall(
  input: LabInput,
  facts: Facts,
): Promise<Installed> {
  return beating(async (signal) => {
    await emit(input.run, {
      step: "install",
      kind: "step.started",
      title:
        "Installing dependencies (npm registry only, through the egress proxy)",
      status: "running",
      attempt: attempt(),
    });
    const r = await install(input, facts, signal);
    await emit(input.run, {
      step: "install",
      kind: "step.finished",
      title: "Dependencies",
      status: r.cancelled
        ? "cancelled"
        : r.head && !/base install failed/.test(r.summary)
          ? "pass"
          : "error",
      ms: r.ms,
      data: { summary: r.summary, egress: r.egress },
    });
    return { head: r.head, base: r.base, summary: r.summary };
  });
}

export async function labCheck(
  input: LabInput,
  item: PlanItem,
  facts: Facts,
  installed: Installed,
  prior: CheckResult[],
): Promise<CheckResult> {
  return beating(async (signal) => {
    if (item.applies)
      await emit(input.run, {
        step: item.id,
        kind: "check.started",
        title: item.title,
        status: "running",
        attempt: attempt(),
      });
    const ran = await runCheck(input, item, facts, installed, prior, signal);
    const result: CheckResult = signal.aborted
      ? {
          ...ran,
          status: "cancelled",
          summary: "stopped: the run was cancelled",
          reports: [],
        }
      : ran;
    await emit(input.run, {
      step: item.id,
      kind: "check.finished",
      title: item.title,
      status: result.status,
      ms: result.ms,
      data: {
        summary: result.summary,
        reports: result.reports,
        counts: result.counts,
      },
    });
    return result;
  });
}

/**
 * Tells the user's channel how a run ended when the fix agent did not report it itself: the checks
 * found nothing for Rox to fix, or Rox crashed. Once per run, like the agent's own report.
 */
export async function labNote(
  input: Pick<LabInput, "run" | "repo" | "pr"> & { report: ReportTarget },
  kind: "checked" | "crashed" | "aborted" | "timed_out" | "budget_killed",
  results: CheckResult[],
  reason: string | null,
): Promise<void> {
  const where = `${input.repo}${input.pr ? ` PR #${input.pr}` : ""}`;
  const failed = results.filter(
    (r) => r.status === "fail" || r.status === "error",
  );
  const passed = results.filter((r) => r.status === "pass").length;
  const lines =
    kind === "budget_killed"
      ? [
          `The run was killed because its cost exceeded the limit: ${reason ?? "cost went above $1.00 USD"}`,
          "Its sandbox was destroyed at once and no pull request was opened.",
        ]
      : kind === "timed_out"
        ? [
            `The run passed its time limit and was stopped: ${reason ?? ""}`,
            "Its sandbox was destroyed. No pull request was opened. Raise Max time per run in Settings > Agent if runs need longer.",
          ]
        : kind === "aborted"
          ? [
              `The run was stopped by hand: ${reason ?? "no reason given"}`,
              "Its sandbox was destroyed. No pull request was opened.",
            ]
          : kind === "crashed"
            ? [
                `Rox hit a problem of its own (not in your code) and stopped: ${reason ?? "unknown error"}`,
                `${passed} checks had passed before it stopped. No pull request was opened.`,
              ]
            : [
                reason
                  ? `The dependencies could not be installed, so Rox could not run the code: ${reason}`
                  : "Tests and the type checker pass, so there is no bug for Rox to fix. No pull request was opened.",
                `${passed} of ${results.length} checks passed.`,
                ...failed.map(
                  (r) =>
                    `${r.title}: ${r.status}, ${r.summary.replace(/\s+/g, " ").slice(0, 180)}`,
                ),
              ];
  await sendRunNote(input.report, {
    run: input.run,
    headline:
      kind === "budget_killed"
        ? `Rox killed run on ${where}: cost exceeded $1.00 USD`
        : kind === "timed_out"
          ? `Rox run on ${where} hit its time limit`
          : kind === "aborted"
            ? `Rox run on ${where} was aborted`
            : kind === "crashed"
              ? `Rox stopped on ${where}: an error of its own`
              : `Rox checked ${where}: nothing for it to fix`,
    lines,
    link: input.pr
      ? `https://github.com/${input.repo}/pull/${input.pr}`
      : undefined,
  });
}

export async function labFinish(
  input: LabInput,
  results: CheckResult[],
  outcome: "completed" | "cancelled" | "failed",
  reason: string | null,
): Promise<void> {
  const count = (s: string) => results.filter((r) => r.status === s).length;
  await emit(input.run, {
    step: "run",
    kind: `run.${outcome}`,
    title:
      outcome === "completed"
        ? `${count("pass")} passed, ${count("fail")} failed, ${count("error")} errors, ${count("skipped")} skipped`
        : (reason ?? outcome),
    status:
      outcome === "completed"
        ? count("fail") + count("error")
          ? "fail"
          : "pass"
        : outcome === "cancelled"
          ? "cancelled"
          : "error",
    data: {
      results: results.map((r) => ({
        id: r.id,
        status: r.status,
        summary: r.summary,
        ms: r.ms,
      })),
      ...(reason ? { reason } : {}),
    },
  });
  await finishRun(
    input.run,
    outcome === "completed"
      ? "succeeded"
      : outcome === "cancelled"
        ? "cancelled"
        : "failed",
    reason,
  );
}

export type FixInput = {
  run: string;
  /** The repository being fixed (the lab's demo app for seeded bugs). */
  repo?: string;
  /** A seeded bug of the lab instead of the installed code of this run. */
  caseId?: string;
  workspaces: string[];
  /** The commits being checked, for the diff the agent sees. */
  head?: string;
  base?: string | null;
  /**
   * Open a pull request in the same repository. "pr": into that pull request's own branch.
   * "seeded": the bug gets a lab branch made from main, and the fix goes into it.
   */
  publish?:
    | { repo: string; kind: "pr"; branch: string }
    | { repo: string; kind: "seeded" }
    /** A Sentry fix: a new branch from the default branch, and a pull request into it. */
    | { repo: string; kind: "incident"; base: string };
  /** A Sentry incident: the fix agent reproduces it in a test first. */
  incident?: Incident | null;
  /** Where the final report goes (the user's choice in Connections); without it, nowhere. */
  report?: ReportTarget;
  /** The user's settings for this run: their model, and whether Rox merges its own fix. */
  settings: RunSettings;
};

/** The pipeline agent (a copy of Tests/Agent_2) and the parts of it labFix uses. */
const KIT = {
  CASES,
  startCase,
  Workspace,
  runFix,
  serviceGates,
  checkpoints,
  commitFiles,
  filesFrom,
  openPullRequest,
};
type Kit = typeof KIT;

/** For a seeded bug: a branch with the bug, made from main, for the fix to be proposed to. */
async function seededBranch(
  kit: Kit,
  repo: string,
  run: string,
  caseId: string,
  ws: Workspace,
  file: string,
): Promise<string> {
  const token = await writeToken(repo);
  const main = await appApi<{ object: { sha: string } }>(
    "GET",
    `/repos/${repo}/git/ref/heads/main`,
    token,
  );
  const seeded = await ws.exec(["git", "-C", ws.root, "show", `HEAD:${file}`]);
  if (seeded.code !== 0) throw new Error("could not read the seeded file");
  const branch = `rox-lab/bug-${caseId}-${run.slice(0, 8)}`;
  await kit.commitFiles(
    repo,
    token,
    branch,
    main.object.sha,
    [{ path: file, content: seeded.stdout }],
    `test: seeded bug "${caseId}" for the Rox Lab`,
  );
  return branch;
}

const publisher =
  (
    kit: Kit,
    target: () => Promise<{ repo: string; base: string }>,
  ): Publisher =>
  async ({ run, ws, title, body, files }) =>
    kit.openPullRequest(await target(), {
      branch: `rox/fix-${run.slice(0, 8)}`,
      files: await kit.filesFrom(ws, files),
      title,
      body,
      message: `${title}\n\nRox Lab run ${run}`,
    });

/**
 * The fix agent. One activity, because the graph saves a checkpoint after every node: when the
 * worker dies, Temporal starts this again elsewhere and the graph continues after the last
 * finished node instead of paying for it twice.
 */
export async function labFix(input: FixInput): Promise<FixResult> {
  return beating(async (signal) => {
    const { run } = input;
    const repo = input.repo ?? REPO;
    const kit = KIT;
    await emit(run, {
      step: "agent",
      kind: "agent.started",
      title: input.caseId
        ? `Seeded bug ${input.caseId}`
        : input.incident
          ? input.incident.source === "betterstack"
            ? "Investigating the Better Stack outage"
            : "Reproducing and fixing the Sentry error"
          : "Fixing the failures",
      status: "running",
      attempt: attempt(),
    });
    let workspace: () => Promise<Workspace>;
    let fresh: () => Promise<Workspace>;
    let publish: Publisher | undefined;
    let source = "";
    let { workspaces } = input;
    if (input.caseId) {
      const bug = kit.CASES.find((c) => c.id === input.caseId);
      if (!bug) throw new Error(`no such seeded bug: ${input.caseId}`);
      const lab = await kit.startCase(bug, run);
      workspaces = [bug.ws];
      workspace = async () => lab.ws;
      fresh = lab.fresh;
      source = lab.source;
      const p = input.publish;
      if (p?.kind === "seeded")
        publish = publisher(kit, async () => ({
          repo: p.repo,
          base: await seededBranch(kit, p.repo, run, bug.id, lab.ws, bug.file),
        }));
    } else {
      const open = async (kind: "agent" | "verify") => {
        const ws = new kit.Workspace(run, kind);
        if (kind === "verify") await ws.close();
        await ws.open();
        return ws;
      };
      const ws = await open("agent");
      workspace = async () => ws;
      fresh = () => open("verify");
      source = volumes(run).work;
      const p = input.publish;
      if (p?.kind === "pr")
        publish = publisher(kit, async () => ({
          repo: p.repo,
          base: p.branch,
        }));
      if (p?.kind === "incident")
        publish = publisher(kit, async () => ({
          repo: p.repo,
          base: p.base,
          intoDefault: true,
        }));
      // The package folders that hold test files. Package.json globs ("apps/*") are not folders.
      const found = await ws.exec([
        "sh",
        "-c",
        `cd ${ws.root} && find . -path ./node_modules -prune -o -path '*/node_modules' -prune -o -type f \\( -name package.json -o -name '*.test.*' -o -name '*.spec.*' \\) -print`,
      ]);
      const paths = found.stdout
        .split(/\r?\n/)
        .map((f) => f.replace(/^\.\//, ""))
        .filter(Boolean);
      const packages = paths
        .filter((f) => f.endsWith("package.json") && f.includes("/"))
        .map((f) => f.slice(0, -"/package.json".length));
      workspaces = [
        ...new Set(
          paths
            .filter((f) => /\.(test|spec)\./.test(f))
            .map(
              (f) =>
                packages
                  .filter((d) => f.startsWith(`${d}/`))
                  .sort((x, y) => y.length - x.length)[0] ??
                // A single-package repository: its tests belong to the root package.
                (paths.includes("package.json") ? "." : undefined),
            )
            .filter((d): d is string => Boolean(d)),
        ),
      ];
    }
    const change =
      input.base && input.head
        ? await promisify(execFile)(
            "git",
            [
              "-C",
              path.join(cacheDir, "checkouts", run),
              "diff",
              "--no-color",
              "--no-ext-diff",
              `${input.base}...${input.head}`,
              "--",
              ".",
              ":(exclude)*lock*",
            ],
            { maxBuffer: 4 * 1024 * 1024, windowsHide: true },
          ).then(
            (r) => r.stdout.slice(0, 20_000),
            () => "",
          )
        : "";
    const { settings } = input;
    const models = await runModels(settings.userId, settings.modelId);
    let result: FixResult;
    try {
      result = await kit.runFix(
        { run, workspaces, change, incident: input.incident ?? null },
        { workspace, fresh },
        {
          checkpointer: await kit.checkpoints(),
          signal,
          publish,
          report: input.report,
          repo,
          models,
          leftUsd: await dayLeftUsd(settings.userId),
          // ROX_LAB_LLM_ONLY=1 on the worker: a seeded-bug run skips k6, Schemathesis, Toxiproxy and
          // the performance check, so a lab run measures the agents and the routing alone.
          services:
            input.caseId && process.env.ROX_LAB_LLM_ONLY === "1"
              ? undefined
              : ({ copy, attempt }) =>
                  kit.serviceGates({
                    run,
                    repo,
                    attempt,
                    copy,
                    source,
                    signal,
                    decide: models.decide,
                  }),
        },
      );
    } catch (error) {
      if (error instanceof BudgetError)
        throw ApplicationFailure.nonRetryable(error.message, "BudgetError");
      throw error;
    }
    // Merge PR (Settings > Agent) is no longer done here: the workflow asks a human first
    // (mergeAwait, then mergeDecide after Approve), and merges only on a yes.
    await mkdir(runDir(run), { recursive: true });
    await setRunOutcome(
      run,
      result.outcome,
      result.pr?.url ?? null,
      result.reason || null,
    );
    // A seeded lab case has no labFinish: the fix agent's end is the run's end.
    if (input.caseId) await finishRun(run, "succeeded", null);
    const patch = result.attempts.at(-1)?.patch ?? "";
    if (result.outcome === "fixed")
      await writeFile(path.join(runDir(run), "fix.patch"), patch);
    return result;
  });
}

/** Destroys every container and volume of the run, and the checkout on the host. */
/** One line in the run's trace, from the workflow (which cannot write files itself). */
export async function labMark(
  run: string,
  kind: string,
  title: string,
): Promise<void> {
  await emit(run, { step: "run", kind, title });
  if (kind === "run.paused") await setRunStatus(run, "paused");
  if (kind === "run.resumed") await setRunStatus(run, "running");
}

/**
 * The kill switch, after the run was terminated: destroys every container, network and volume of
 * the run now, and records in the trace where it stopped (the workflow's step, and the agent's
 * last node when the agent was running). Returns that place.
 */
export async function labDestroy(
  run: string,
  step: string,
  why: string,
): Promise<string> {
  const t0 = Date.now();
  const last = (await readEvents(run))
    .filter((e) => e.kind !== "tool.call" && e.kind !== "model.call")
    .at(-1);
  // The UI's kill switch does not ask the workflow where it was (no waiting), so the last step
  // written to the trace says it.
  const at =
    step === "fix agent" && last
      ? `fix agent, node "${last.step}"`
      : step === "unknown" && last
        ? `"${last.title}"`
        : step;
  const destroyed = await Promise.all([
    destroyRun(run),
    ...[1, 2, 3].map((n) => destroyRun(`${run}-svc${n}`)),
  ]);
  // One trace line per thing the kill removed, so the user sees exactly what was killed.
  const killed = async (what: string, verb: string, names: string[]) => {
    for (const name of names)
      await emit(run, {
        step: "run",
        kind: "kill.removed",
        title: `${verb} ${what} ${name}`,
        status: "cancelled",
        data: { what, name },
      });
  };
  const all = (k: "containers" | "networks" | "volumes") =>
    destroyed.flatMap((d) => d.names[k]);
  await killed("container", "Killed", all("containers"));
  await killed("network", "Removed", all("networks"));
  await killed("volume", "Removed", all("volumes"));
  await rm(path.join(cacheDir, "checkouts", run), {
    recursive: true,
    force: true,
  });
  await emit(run, {
    step: "run",
    kind: "kill.removed",
    title: "Deleted the code checkout",
    status: "cancelled",
  });
  const total = (k: "containers" | "networks" | "volumes") =>
    destroyed.reduce((sum, d) => sum + d[k], 0);
  await emit(run, {
    step: "run",
    kind: "run.aborted",
    title: `Killed at ${at}: ${why}. Destroyed ${total("containers")} containers, ${total("networks")} networks, ${total("volumes")} volumes`,
    status: "cancelled",
    ms: Date.now() - t0,
    data: { at, why, lastEvent: last?.kind ?? null },
  });
  // The web already marked it cancelled when the switch was pressed; this covers `pnpm lab abort`.
  await finishRun(run, "cancelled", `${why} (stopped at: ${at})`);
  return at;
}

export async function labCleanup(
  input: Pick<LabInput, "run"> & {
    /** The run goes on without a sandbox (waiting for merge approval): do not end it here. */
    keepOpen?: boolean;
  },
): Promise<void> {
  // The app stages Verify started for each attempt, in case a crash left one behind.
  for (let n = 1; n <= 3; n++) await destroyRun(`${input.run}-svc${n}`);
  const removed = await destroyRun(input.run);
  await rm(path.join(cacheDir, "checkouts", input.run), {
    recursive: true,
    force: true,
  });
  await emit(input.run, {
    step: "run",
    kind: "sandbox.destroyed",
    title: `Sandbox destroyed: ${removed.containers} containers, ${removed.networks} networks, ${removed.volumes} volumes`,
    data: removed,
  });
  // Only when nothing recorded the end before (a crashed lab case): never leave a run "running".
  if (!input.keepOpen)
    await finishRun(input.run, "failed", "the run ended without saying how");
}

// --- The pipeline agent: language gate, code index, check plan, its checks, security hunt.
// Every one of these ends normally even when something inside fails: the failure is written to
// the trace and the run goes on with a safe fallback (the shared plan, no hunt).

const checkoutDir = (run: string) => path.join(cacheDir, "checkouts", run);
const agent2Dir = (run: string) => path.join(runDir(run), "agent2");
const soft = async <T>(
  run: string,
  what: string,
  fallback: T,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (Context.current().cancellationSignal.aborted) throw e;
    if (e instanceof BudgetError)
      throw ApplicationFailure.nonRetryable(e.message, "BudgetError");
    await emit(run, {
      step: "agent2",
      kind: "agent2.failed",
      title: `${what} failed; the run goes on without it: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`,
      status: "error",
    });
    return fallback;
  }
};

/** U0 + stack. Returns whether the run may go on, and the message when it may not. */
export async function agent2Gate(
  input: LabInput,
): Promise<{ ok: boolean; message: string | null }> {
  return beating(async () =>
    soft<{ ok: boolean; message: string | null }>(
      input.run,
      "The language gate",
      { ok: true, message: null },
      async () => {
        const g = await gateStep({
          run: input.run,
          dir: checkoutDir(input.run),
          base: input.base,
          head: input.head,
        });
        await mkdir(agent2Dir(input.run), { recursive: true });
        await writeFile(
          path.join(agent2Dir(input.run), "gate.json"),
          JSON.stringify(g),
        );
        return { ok: g.gate.ok, message: g.gate.message };
      },
    ),
  );
}

/** Tells the user's channel that Rox stopped at the language gate. */
export async function agent2Stop(
  input: Pick<LabInput, "run" | "repo" | "pr">,
  message: string,
  report: ReportTarget | null,
): Promise<void> {
  await emit(input.run, {
    step: "run",
    kind: "run.unsupported",
    title: message,
    status: "skipped",
  });
  if (report)
    await sendRunNote(report, {
      run: input.run,
      headline: `Rox did not check ${input.repo}${input.pr ? ` PR #${input.pr}` : ""}`,
      lines: [message],
    }).catch(() => false);
}

/** U2 index + reach + U1 profile, on the installed copy. */
export async function agent2Analyze(
  input: LabInput,
  installed: Installed,
): Promise<{ ok: boolean }> {
  return beating(async (signal) =>
    soft<{ ok: boolean }>(
      input.run,
      "The code index",
      { ok: false },
      async () => {
        const { readFile } = await import("node:fs/promises");
        const gate = JSON.parse(
          await readFile(path.join(agent2Dir(input.run), "gate.json"), "utf8"),
        ) as GateStep;
        const v = volumes(input.run);
        await analyzeStep({
          run: input.run,
          dir: checkoutDir(input.run),
          base: input.base,
          head: input.head,
          gate,
          volume: v.work,
          baseVolume: installed.base ? v.base : null,
          signal,
        });
        return { ok: true };
      },
    ),
  );
}

/** U3: Agent_2's check plan. Falls back to the safe plan (every applicable check) without analysis. */
export async function agent2Plan(
  input: LabInput,
  facts: Facts,
): Promise<Plan2Item[]> {
  return beating(async () => {
    const { stack, analysis } = await loadAnalysis(input.run);
    let outgoing: boolean | null = null;
    if (analysis)
      outgoing = await soft(
        input.run,
        "Finding outgoing calls",
        null as boolean | null,
        async () => {
          const { readFile } = await import("node:fs/promises");
          const head = JSON.parse(
            await readFile(
              path.join(agent2Dir(input.run), "index-head.json"),
              "utf8",
            ),
          ) as { externals: Record<string, string[]> };
          const texts = new Map<string, string | null>();
          for (const f of new Set([
            ...analysis.profile.files.map((x) => x.path),
            ...analysis.reach.callers.map((c) => c.id.split("#")[0] ?? ""),
          ]))
            texts.set(
              f,
              await readFile(
                path.join(checkoutDir(input.run), f),
                "utf8",
              ).catch(() => null),
            );
          return outgoingCalls(
            analysis,
            head.externals,
            (f) => texts.get(f) ?? null,
          );
        },
      );
    const plan = planChecks2({
      facts,
      stack,
      analysis,
      hasBase: Boolean(input.base),
      outgoing,
    });
    await emit(input.run, {
      step: "agent2",
      kind: "agent2.plan",
      title: `Check plan: ${plan.filter((p) => p.applies).length} run, ${plan.filter((p) => !p.applies).length} skipped${analysis ? "" : " (not narrowed: no change analysis)"}`,
      data: {
        plan: plan.map((p) => ({
          id: p.id,
          title: p.title,
          applies: p.applies,
          why: p.why,
        })),
      },
    });
    return plan;
  });
}

/** One Agent_2 check. Never throws: a crash is an "error" result. */
export async function agent2Check(
  input: LabInput,
  item: PlanItem & Partial<Plan2Item>,
  facts: Facts,
  installed: Installed,
  prior: CheckResult[],
): Promise<CheckResult> {
  return beating(async (signal) => {
    if (item.applies)
      await emit(input.run, {
        step: item.id,
        kind: "check.started",
        title: item.title,
        status: "running",
        attempt: attempt(),
      });
    const { stack } = await loadAnalysis(input.run);
    const result = await runCheck2(
      input,
      { runner: "shared", ...item },
      facts,
      installed,
      prior,
      stack,
      signal,
    );
    await emit(input.run, {
      step: item.id,
      kind: "check.finished",
      title: item.title,
      status: result.status,
      ms: result.ms,
      data: {
        summary: result.summary,
        reports: result.reports,
        counts: result.counts,
      },
    });
    return result;
  });
}

/** U4: the security hunt. Never throws. */
export async function agent2Hunt(input: LabInput): Promise<HuntResult | null> {
  return beating(async (signal) =>
    soft(
      input.run,
      "The security hunt",
      null as HuntResult | null,
      async () => {
        const { analysis } = await loadAnalysis(input.run);
        if (!analysis) {
          await emit(input.run, {
            step: "hunt",
            kind: "hunt.skipped",
            title: "Security hunt skipped: there is no change analysis",
            status: "skipped",
          });
          return null;
        }
        const diff = input.base
          ? await promisify(execFile)(
              "git",
              [
                "-C",
                checkoutDir(input.run),
                "diff",
                "--no-color",
                "--no-ext-diff",
                `${input.base}...${input.head}`,
                "--",
                ".",
                ":(exclude)*lock*",
              ],
              { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
            ).then(
              (r) => r.stdout,
              () => "",
            )
          : "";
        let ws: Workspace | null = null;
        const workspace = async () => {
          if (ws) return ws;
          const w = new Workspace(input.run, "verify");
          await w.close();
          await w.open();
          ws = w;
          return w;
        };
        try {
          const checkpointer = await checkpoints().catch(() => undefined);
          const settings =
            input.settings ?? (await runSettings(input.origin?.userId));
          return await runHunt({
            run: input.run,
            diff,
            analysis,
            workspace,
            checkpointer,
            signal,
            models: await runModels(settings.userId, settings.modelId),
            leftUsd: await dayLeftUsd(settings.userId),
          });
        } finally {
          if (ws) await (ws as Workspace).close().catch(() => {});
        }
      },
    ),
  );
}

// ---------- Merge approval (human in the loop) ----------

export type MergeAsk = {
  run: string;
  repo: string;
  pr: { number: number; url: string };
  report: ReportTarget | null;
  hours: number;
};

/**
 * Merge PR is on and the fix was accepted: the run waits for a human. Marks the run paused, writes
 * `merge.awaiting` (the run sheet shows Approve and Reject from it) and asks the report app too.
 */
export async function mergeAwait(a: MergeAsk): Promise<void> {
  await setRunStatus(a.run, "paused");
  let asked: string | null = null;
  let askError: string | null = null;
  if (a.report)
    asked = await sendMergeApprovalRequest(a.report, a).catch((e) => {
      askError = e instanceof Error ? e.message : String(e);
      return null;
    });
  await emit(a.run, {
    step: "publish",
    kind: "merge.awaiting",
    title: `Approval needed: merge pull request #${a.pr.number}? Approve or Reject here${
      a.report
        ? asked
          ? ` or in ${a.report.to}`
          : ` (asking in ${a.report.to} failed: ${String(askError).slice(0, 120)})`
        : ""
    }`,
    status: "running",
    data: {
      url: a.pr.url,
      number: a.pr.number,
      until: new Date(Date.now() + a.hours * 3_600_000).toISOString(),
      ...(asked ? { asked: `${a.report?.to}:${asked}` } : {}),
    },
  });
}

/** After the wait: merge on Approve; on Reject or no answer, the pull request stays open. */
export async function mergeDecide(
  a: MergeAsk & {
    decision: { approve: boolean; by: string; via: string } | null;
  },
): Promise<void> {
  await setRunStatus(a.run, "running");
  const note = (headline: string, lines: string[]) =>
    a.report
      ? sendRunNote(
          a.report,
          { run: a.run, headline, lines, link: a.pr.url },
          "merge.note",
        )
      : Promise.resolve(true);
  const d = a.decision;
  if (!d?.approve) {
    const title = d
      ? `Merge rejected by ${d.by} (${d.via}): pull request #${a.pr.number} stays open`
      : `No answer within ${a.hours} hours: pull request #${a.pr.number} stays open for a human`;
    await emit(a.run, {
      step: "publish",
      kind: d ? "merge.rejected" : "merge.expired",
      title,
      status: "skipped",
    });
    await note(`Rox did not merge ${a.repo} #${a.pr.number}`, [title]);
    return;
  }
  try {
    const sha = await mergePullRequest(
      a.repo,
      a.pr.number,
      `fix: Rox run ${a.run.slice(0, 8)}`,
    );
    await markMerged(a.run);
    await emit(a.run, {
      step: "publish",
      kind: "pr.merged",
      title: `Merged pull request #${a.pr.number} (${sha.slice(0, 7)}), approved by ${d.by} in ${d.via}`,
      status: "pass",
      data: { url: a.pr.url, sha, approvedBy: d.by, via: d.via },
    });
    await note(`Rox merged its fix: ${a.repo} #${a.pr.number}`, [
      `Approved by ${d.by} in ${d.via}.`,
      `Merge commit ${sha.slice(0, 7)}.`,
    ]);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    await emit(a.run, {
      step: "publish",
      kind: "pr.merge_failed",
      title: `Approved, but GitHub refused the merge of #${a.pr.number}; it stays open: ${why.slice(0, 200)}`,
      status: "error",
    });
    await note(`Rox could not merge ${a.repo} #${a.pr.number}`, [
      `GitHub said: ${why.slice(0, 300)}`,
      "The pull request stays open for you to merge.",
    ]);
  }
}

// ---------- Quick Judge Mode ----------

/**
 * A demo run's commits on the bundled app (pipeline/src/demo.ts), and what it stands for. Local
 * git only: nothing is fetched from or pushed to GitHub.
 */
export async function demoPrepare(scenarioId: string): Promise<{
  repo: string;
  base: string;
  head: string;
  kind: "pr" | "ci" | "sentry";
  trigger: string;
  title: string;
  pr: number | null;
  sentryIssueId: string | null;
}> {
  const s = demoScenario(scenarioId);
  if (!s)
    throw ApplicationFailure.nonRetryable(
      `No demo scenario "${scenarioId}"`,
      "DemoError",
    );
  const { base, head } = await prepareDemoCommits(s);
  return {
    repo: DEMO_REPO,
    base,
    head,
    kind: s.kind,
    trigger: s.trigger,
    title: s.title,
    pr: s.pr,
    sentryIssueId: s.sentry?.issueId ?? null,
  };
}

// ---------- Sentry incidents ----------

/** The head of the repository's default branch: what a Sentry incident run checks out. */
export async function incidentHead(
  repo: string,
): Promise<{ sha: string; branch: string }> {
  const token = await readToken(repo);
  const { default_branch: branch } = await appApi<{ default_branch: string }>(
    "GET",
    `/repos/${repo}`,
    token,
  );
  return { sha: await commitSha(repo, branch), branch };
}

export type IncidentInput = {
  run: string;
  repo: string | null;
  /** Which app reported it; Sentry when not said (runs started before sources existed). */
  source?: IncidentSource;
  trigger: string;
  why: string;
  /** Sentry: the issue id. Better Stack: the incident id. */
  issueId: string;
  title: string;
  link: string | null;
  report: ReportTarget | null;
  /** Better Stack: the user's connected Sentry project, to look for the error behind the outage. */
  sentryProjectId?: string | null;
};

/**
 * First step of a Sentry incident run: reads the issue's latest event from Sentry (exception,
 * the in-app frame where it broke, release, service) and tells the user's channel. Event text is
 * data: it is only quoted, never followed.
 */
/** Sentry names files in many ways ("app:///", "webpack-internal:///./", "./"); a repo path is wanted. */
const repoPath = (file: string) =>
  file
    .replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, "")
    .replace(/^[a-z][\w+.-]*:\/\/\/?/i, "")
    .replace(/^\.?\//, "")
    .replace(/[?#].*$/, "");

/**
 * The recent commits that touched the file that threw, or the latest on the default branch when
 * Sentry's file name is not a repository path. Read-only. "sha date message" each.
 */
async function recentCommits(
  repo: string,
  file: string | null,
): Promise<{ commits: string[]; scope: string }> {
  const token = await readToken(repo);
  type C = {
    sha: string;
    commit: { message: string; author?: { date?: string } };
  };
  const line = (c: C) =>
    `${c.sha.slice(0, 7)} ${c.commit.author?.date?.slice(0, 10) ?? ""} ${c.commit.message.split("\n")[0]?.slice(0, 100)}`;
  let path = file ? repoPath(file) : "";
  // An absolute path from the machine that ran the app ("R:/app/apps/api/src/x.ts", "/srv/app/src/x.ts"):
  // keep it from the first folder that exists at the root of the repository.
  if (path) {
    const root = await appApi<{ name: string }[]>(
      "GET",
      `/repos/${repo}/contents/`,
      token,
    ).catch(() => []);
    const names = new Set(root.map((e) => e.name));
    const parts = path.split("/");
    const at = parts.findIndex((p) => names.has(p));
    if (at > 0) path = parts.slice(at).join("/");
  }
  if (path) {
    const byFile = await appApi<C[]>(
      "GET",
      `/repos/${repo}/commits?per_page=5&path=${encodeURIComponent(path)}`,
      token,
    ).catch(() => []);
    if (byFile.length) return { commits: byFile.map(line), scope: path };
  }
  const latest = await appApi<C[]>(
    "GET",
    `/repos/${repo}/commits?per_page=5`,
    token,
  ).catch(() => []);
  return { commits: latest.map(line), scope: "the default branch" };
}

/**
 * Step 1 and 2 of a Sentry run: what broke, how bad, new or a regression (from Sentry), and what
 * changed near the code that threw (from GitHub). The result goes to the fix agent as data.
 */
export async function incidentBrief(input: IncidentInput): Promise<Incident> {
  // Each app has its own intake; everything after it is shared.
  if (input.source === "betterstack") return betterstackBrief(input);
  const t0 = Date.now();
  await emit(input.run, {
    step: "incident",
    kind: "incident.received",
    title: `Sentry ${input.trigger.replace("sentry:", "").replace("_", " ")}: ${input.title}`,
    status: "running",
    data: { why: input.why, issueId: input.issueId, link: input.link },
  });
  // Quick Judge Mode: a recorded Sentry event of the bundled demo app, read instead of Sentry's API.
  const recorded = isDemoRepo(input.repo)
    ? DEMO_SCENARIOS.find((s) => s.sentry?.issueId === input.issueId)?.sentry
    : null;
  if (isDemoRepo(input.repo) && !recorded)
    throw new Error(`No recorded demo event ${input.issueId}`);
  const sentry = recorded ? null : sentryFromEnv();
  if (!recorded && !sentry)
    throw new Error("SENTRY_AUTH_TOKEN and SENTRY_ORG are not set in .env");
  const facts = recorded
    ? recorded.facts
    : await incidentFacts(
        sentry as NonNullable<ReturnType<typeof sentryFromEnv>>,
        input.issueId,
      );
  // Event text is data: quoted into the trace, never followed.
  await emit(input.run, {
    step: "incident",
    kind: "incident.facts",
    title: facts.exception
      ? `${facts.exception}${facts.frame ? ` at ${facts.frame}` : ""}`
      : `Read issue ${input.issueId} from Sentry`,
    status: "pass",
    ms: Date.now() - t0,
    data: {
      summary: [facts.service, facts.release, facts.environment]
        .filter(Boolean)
        .join(" Â· "),
      link: input.link ?? facts.link ?? null,
    },
  });
  // How bad, and is it new.
  const impact = [
    facts.users !== null ? `${facts.users} users affected` : null,
    facts.count !== null ? `${facts.count} events` : null,
    facts.firstSeen
      ? `first seen ${facts.firstSeen.slice(0, 16).replace("T", " ")}`
      : null,
    facts.regressed
      ? "a REGRESSION (it was resolved and came back)"
      : input.trigger === "sentry:new_issue"
        ? "a new issue"
        : null,
  ].filter(Boolean);
  await emit(input.run, {
    step: "incident",
    kind: "incident.triage",
    title: impact.length ? impact.join(", ") : "Impact not known",
    status: "pass",
    data: {
      users: facts.users,
      count: facts.count,
      regressed: facts.regressed,
    },
  });
  // What changed near the code that threw.
  const recent =
    input.repo && !isDemoRepo(input.repo)
      ? await recentCommits(input.repo, facts.file).catch(() => ({
          commits: [] as string[],
          scope: "",
        }))
      : { commits: [] as string[], scope: "" };
  await emit(input.run, {
    step: "incident",
    kind: "incident.commits",
    title: recent.commits.length
      ? `Recent changes to ${recent.scope}: ${recent.commits[0]}`
      : "No recent commits found",
    status: "pass",
    data: { summary: recent.commits.join("\n"), scope: recent.scope },
  });
  // The same facts as evidence diagnose can cite, if the run ends without a fix.
  const evidence: Evidence[] = [
    {
      id: "E1",
      kind: "incident",
      title: `Sentry issue ${input.issueId}: ${facts.title || input.title}`,
      detail: [
        facts.exception,
        facts.frame ? `at ${facts.frame}` : null,
        facts.stack.length ? facts.stack.join("\n") : null,
      ]
        .filter(Boolean)
        .join("\n"),
      link: input.link ?? facts.link,
    },
    {
      id: "E2",
      kind: "note",
      title: "Impact",
      detail: impact.length ? impact.join(", ") : "not known",
    },
    ...recent.commits.map((c, i) => ({
      id: `E${3 + i}`,
      kind: "commit" as const,
      title: `Recent commit to ${recent.scope}`,
      detail: c,
    })),
  ];
  const incident: Incident = {
    source: "sentry",
    symptom: null,
    startedAt: facts.firstSeen,
    url: null,
    sentryIssueId: input.issueId,
    evidence,
    trigger: input.trigger,
    issueId: input.issueId,
    title: facts.title || input.title,
    why: input.why,
    link: input.link ?? facts.link,
    exception: facts.exception,
    frame: facts.frame,
    stack: facts.stack,
    release: facts.release,
    environment: facts.environment,
    users: facts.users,
    count: facts.count,
    firstSeen: facts.firstSeen,
    regressed: facts.regressed,
    commits: recent.commits,
  };
  if (input.report)
    await sendRunNote(
      input.report,
      {
        run: input.run,
        headline: `Sentry ${input.trigger.replace("sentry:", "").replace("_", " ")}: ${facts.title}`,
        lines: [
          `Why Rox woke up: ${input.why}`,
          ...(input.repo ? [`Repository: ${input.repo}`] : []),
          ...(facts.exception ? [`Exception: ${facts.exception}`] : []),
          ...(facts.frame ? [`Where: ${facts.frame}`] : []),
          ...(facts.service ? [`Service: ${facts.service}`] : []),
          ...(facts.release ? [`Release: ${facts.release}`] : []),
          ...(facts.environment ? [`Environment: ${facts.environment}`] : []),
          ...(impact.length ? [`Impact: ${impact.join(", ")}`] : []),
          "Rox is reproducing it in a test and working on a fix.",
        ],
        link: input.link ?? facts.link ?? undefined,
      },
      "note.sent",
    );
  return incident;
}

/** Commits on the default branch just before `until`, each with its changed files and diff. */
async function commitsBefore(
  repo: string,
  until: string | null,
  n = 3,
): Promise<{ line: string; diff: string }[]> {
  const token = await readToken(repo);
  type C = {
    sha: string;
    commit: { message: string; author?: { date?: string } };
  };
  const list = await appApi<C[]>(
    "GET",
    `/repos/${repo}/commits?per_page=${n}${until ? `&until=${encodeURIComponent(until)}` : ""}`,
    token,
  ).catch(() => [] as C[]);
  return Promise.all(
    list.map(async (c) => {
      const line = `${c.sha.slice(0, 7)} ${c.commit.author?.date?.slice(0, 16).replace("T", " ") ?? ""} ${c.commit.message.split("\n")[0]?.slice(0, 100)}`;
      const one = await appApi<{
        files?: { filename: string; patch?: string }[];
      }>("GET", `/repos/${repo}/commits/${c.sha}`, token).catch(() => ({
        files: [],
      }));
      const diff = (one.files ?? [])
        .slice(0, 6)
        .map((f) => `--- ${f.filename}\n${(f.patch ?? "").slice(0, 700)}`)
        .join("\n")
        .slice(0, 2400);
      return { line, diff };
    }),
  );
}

/** One request to the monitored URL from the worker: status, time and the start of the body. */
async function probe(url: string): Promise<string> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.text().catch(() => "")).slice(0, 400);
    return `HTTP ${res.status} in ${Date.now() - t0} ms${body ? `\n${body}` : ""}`;
  } catch (error) {
    return `No answer after ${Date.now() - t0} ms: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Better Stack's intake: an outage, which says what is down but not why. Reads the incident back
 * from Better Stack, then gathers evidence with plain code: Sentry errors in the same window (when
 * the user connected Sentry), the commits just before it started (with their diffs), and a probe
 * of the URL when the incident has one. The evidence node weighs it; diagnose explains it.
 */
async function betterstackBrief(input: IncidentInput): Promise<Incident> {
  const t0 = Date.now();
  const s = betterstackFromEnv();
  if (!s) throw new Error("BETTERSTACK_API_TOKEN is not set in .env");
  const bs = await getIncident(s, input.issueId);
  const symptom = `${bs.source?.kind ?? "monitor"} "${bs.name}" is down${bs.cause ? `: ${bs.cause}` : ""}`;
  await emit(input.run, {
    step: "incident",
    kind: "incident.received",
    title: `Better Stack outage: ${symptom}`,
    status: "running",
    data: { why: input.why, incidentId: bs.id, startedAt: bs.startedAt },
  });

  const evidence: Evidence[] = [];
  const add = (e: Omit<Evidence, "id">) =>
    evidence.push({ id: `E${evidence.length + 1}`, ...e });
  add({
    kind: "incident",
    title: `Better Stack incident ${bs.id}: ${symptom}`,
    detail: [
      `Started: ${bs.startedAt ?? "unknown"}`,
      `Now: ${bs.resolvedAt ? `resolved at ${bs.resolvedAt}` : bs.status}`,
      bs.url
        ? `URL: ${bs.url}`
        : "No URL (a heartbeat: the app reports in, nothing to call)",
      bs.responseContent ? `Response: ${bs.responseContent}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    link: input.link,
  });

  // 1. Errors in Sentry around the time it went down, if the user connected Sentry.
  const sentry = sentryFromEnv();
  if (sentry && input.sentryProjectId && bs.startedAt) {
    const at = Date.parse(bs.startedAt);
    const issues = await issuesInWindow(
      sentry,
      input.sentryProjectId,
      new Date(at - 15 * 60_000).toISOString(),
      new Date(at + 5 * 60_000).toISOString(),
      3,
    ).catch(() => []);
    for (const issue of issues) {
      const f = await incidentFacts(sentry, issue.id).catch(() => null);
      add({
        kind: "sentry_error",
        title: `Sentry issue ${issue.id}: ${f?.exception ?? issue.title}`,
        detail: [
          f?.frame ? `at ${f.frame}` : issue.culprit,
          f?.stack.length ? f.stack.join("\n") : null,
          f?.lastSeen ? `last seen ${f.lastSeen}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        link: f?.link ?? null,
        error: {
          issueId: issue.id,
          exception: f?.exception ?? null,
          frame: f?.frame ?? null,
          stack: f?.stack ?? [],
          release: f?.release ?? null,
          environment: f?.environment ?? null,
        },
      });
    }
    if (!issues.length)
      add({
        kind: "note",
        title: "Sentry: no errors in the window",
        detail: `No Sentry issue was seen from 15 minutes before to 5 minutes after ${bs.startedAt}.`,
      });
  } else
    add({
      kind: "note",
      title: "Sentry not checked",
      detail: sentry
        ? "The user has not connected a Sentry project, so errors could not be matched."
        : "Sentry is not set up on this server.",
    });

  // 2. What changed in the code just before it went down.
  if (input.repo)
    for (const c of await commitsBefore(input.repo, bs.startedAt).catch(
      () => [],
    ))
      add({
        kind: "commit",
        title: `Commit ${c.line}`,
        detail: c.diff || c.line,
      });

  // 3. The monitored URL, right now.
  if (bs.url)
    add({
      kind: "probe",
      title: `Probe of ${bs.url}`,
      detail: await probe(bs.url),
    });

  await emit(input.run, {
    step: "incident",
    kind: "incident.evidence",
    title: `Gathered ${evidence.length} pieces of evidence`,
    status: "pass",
    ms: Date.now() - t0,
    data: {
      evidence: evidence.map(({ id, kind, title }) => ({ id, kind, title })),
    },
  });

  if (input.report)
    await sendRunNote(
      input.report,
      {
        run: input.run,
        headline: `Better Stack: ${symptom}`,
        lines: [
          `Why Rox woke up: ${input.why}`,
          ...(input.repo ? [`Repository: ${input.repo}`] : []),
          `Started: ${bs.startedAt ?? "unknown"}`,
          "Rox is looking for the cause and will report back.",
        ],
      },
      "note.sent",
    );

  return {
    source: "betterstack",
    symptom,
    startedAt: bs.startedAt,
    url: bs.url,
    sentryIssueId: null,
    evidence,
    trigger: input.trigger,
    issueId: bs.id,
    title: bs.name,
    why: input.why,
    link: input.link,
    exception: null,
    frame: null,
    stack: [],
    release: null,
    environment: null,
    users: null,
    count: null,
    firstSeen: bs.startedAt,
    regressed: false,
    commits: evidence.filter((e) => e.kind === "commit").map((e) => e.title),
  };
}
