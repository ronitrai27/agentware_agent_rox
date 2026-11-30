import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  decide,
  details,
  summarize,
  validSignature,
} from "@/lib/github-webhook";
import { reportTarget } from "@/lib/report-connections";
import { type PrRun, startPrRun } from "@/lib/rox-runs";
import { recordEvent, replacedBecause, short } from "@/lib/webhook-ledger";

export const dynamic = "force-dynamic";

/** The Rox user whose setup points at this repository, and the triggers they turned on. */
async function roxUser(installation: unknown, repo: string) {
  try {
    const { rows } = await db().query<{ user_id: string; triggers: string[] }>(
      `SELECT user_id, triggers FROM user_setup
        WHERE repo_installation_id = $1 AND lower(repo) = lower($2)`,
      [installation, repo],
    );
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

type PrRef = {
  number?: number;
  head?: { sha?: string; ref?: string };
  base?: { sha?: string; ref?: string };
};

/** Starts the fix run in the background and logs how that went. Never awaited by the request. */
function launch(
  userId: string,
  run: Omit<PrRun, "report" | "userId">,
  label: string,
) {
  void reportTarget(userId)
    .catch(() => null)
    .then((report) => startPrRun({ ...run, report, userId }))
    .then(
      (s) =>
        console.log(
          "skipped" in s
            ? `[webhook] did not start Rox for ${label}: ${s.skipped}`
            : `[webhook] started Rox for ${label}: ${s.workflowId} run ${s.runId}`,
        ),
      (error) =>
        console.error(
          `[webhook] could not start Rox for ${label} (are Temporal and pnpm temporal:worker running?): ${error instanceof Error ? error.message : error}`,
        ),
    );
}

/** Where GitHub (through the relay) tells Rox what happened. For now it records and logs. */
export async function POST(request: Request) {
  const secret = process.env.GITHUB_APP_WEBHOOK_SECRET;
  if (!secret)
    return NextResponse.json({ error: "not_configured" }, { status: 503 });

  const body = await request.text();
  const delivery = request.headers.get("x-github-delivery") ?? "";
  const event = request.headers.get("x-github-event") ?? "";
  if (
    !validSignature(body, request.headers.get("x-hub-signature-256"), secret)
  ) {
    console.warn(
      `[webhook] REJECTED ${event || "?"} delivery=${delivery || "?"}: the signature does not match GITHUB_APP_WEBHOOK_SECRET`,
    );
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });
  }
  if (!event || !delivery)
    return NextResponse.json({ error: "bad_request" }, { status: 400 });

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }

  const p = payload as {
    action?: string;
    repository?: { full_name?: string };
    installation?: { id?: number };
    sender?: { login?: string };
  };
  const repo = p.repository?.full_name ?? null;
  const verdict = decide(event, payload);
  const summary = summarize(event, payload);
  const owner =
    verdict.trigger && repo ? await roxUser(p.installation?.id, repo) : null;
  const userId = owner?.user_id ?? null;
  const on = (trigger: string) => owner?.triggers.includes(trigger) ?? false;
  const entry = {
    delivery,
    event,
    action: p.action ?? null,
    repo,
    installation: p.installation?.id ?? null,
    sender: p.sender?.login ?? null,
    summary,
    verdict,
    userId,
  };

  let result: Awaited<ReturnType<typeof recordEvent>>;
  try {
    result = await recordEvent(entry);
  } catch (error) {
    console.error(
      `[webhook] could not record ${event} delivery=${delivery}: ${error instanceof Error ? error.message : error}`,
    );
    // GitHub shows the delivery as failed, and it can be sent again from the App's settings.
    return NextResponse.json({ error: "ledger_unavailable" }, { status: 503 });
  }

  const name = `${event}${p.action ? `.${p.action}` : ""}`;
  if (result.duplicate) {
    console.log(
      `\n[webhook] ${name} delivery=${delivery}\n  DUPLICATE: GitHub sent this delivery again. Already recorded, nothing done.\n`,
    );
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const lines = [
    `[webhook] ${name}  delivery=${delivery}`,
    ...details(event, payload).map(([k, v]) => `  ${k.padEnd(14)}${v}`),
    `  ${"listened".padEnd(14)}${verdict.trigger ? "TRUE" : "false"}`,
    `  ${"decision".padEnd(14)}${verdict.trigger ? `${verdict.kind}: ${verdict.why}` : `ignored: ${verdict.why}`}`,
  ];
  if (verdict.trigger) {
    lines.push(
      `  ${"run key".padEnd(14)}${verdict.key}`,
      `  ${"rox user".padEnd(14)}${userId ? `matched ${userId.slice(0, 8)}` : "none: no Rox user has chosen this repository"}`,
    );
    for (const r of result.replaced)
      lines.push(
        `  ${"SUPERSEDED".padEnd(14)}${r.prNumber ? `PR #${r.prNumber} ` : ""}${short(r.sha)} on ${r.branch ?? "-"} (delivery ${r.delivery}) after ${r.ageSeconds}s: ${replacedBecause(entry)}`,
      );
    if (result.replaced.length === 0)
      lines.push(
        `  ${"superseded".padEnd(14)}nothing, no older ${verdict.kind} was active`,
      );
  }
  console.log(`\n${lines.join("\n")}\n`);

  // A pull request into the default branch of a repository a Rox user chose: start the fix run
  // in Temporal. Not awaited: the work runs in the background, never in this request.
  if (verdict.trigger && verdict.kind === "pr_to_default" && userId && repo) {
    const p = (payload as { pull_request?: PrRef & { title?: string } })
      .pull_request;
    if (!on("github:pr_main"))
      console.log(
        "[webhook] PR into main: the trigger is off in Settings > Workflow",
      );
    else if (p?.number && p.head?.sha && p.head.ref && p.base?.sha)
      launch(
        userId,
        {
          repo,
          pr: p.number,
          head: p.head.sha,
          base: p.base.sha,
          prBranch: p.head.ref,
          title: p.title ?? null,
          eventId: delivery,
          trigger: "github:pr_main",
        },
        `PR #${p.number}`,
      );
  }

  // A CI check failed on a pull request into main: the same fix run, started by the failure.
  // A failure with no pull request (a push straight to a branch) has nothing to fix it on.
  if (verdict.trigger && verdict.kind === "ci_failed" && userId && repo) {
    const c = (
      payload as {
        check_run?: { name?: string; pull_requests?: PrRef[] };
        repository?: { default_branch?: string };
      }
    ).check_run;
    const main = (payload as { repository?: { default_branch?: string } })
      .repository?.default_branch;
    const pr = c?.pull_requests?.find((x) => x.base?.ref === main);
    if (!on("github:failed_ci"))
      console.log(
        "[webhook] failed CI: the trigger is off in Settings > Workflow",
      );
    else if (!pr?.number || !pr.head?.sha || !pr.head.ref || !pr.base?.sha)
      console.log(
        `[webhook] failed CI: no open pull request into ${main} for this check, nothing to fix on`,
      );
    else
      launch(
        userId,
        {
          repo,
          pr: pr.number,
          head: pr.head.sha,
          base: pr.base.sha,
          prBranch: pr.head.ref,
          title: `CI failed: ${c?.name ?? "check"}`,
          eventId: delivery,
          trigger: "github:failed_ci",
        },
        `failed CI on PR #${pr.number}`,
      );
  }

  // Answer at once. The work itself runs in the background, never in this request.
  return NextResponse.json(
    {
      ok: true,
      event,
      listened: verdict.trigger,
      superseded: result.replaced.length,
    },
    { status: 202 },
  );
}
