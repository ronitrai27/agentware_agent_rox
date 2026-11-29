// Better Stack incidents: what arrived and what Rox does with it. The webhook body only says WHICH
// incident changed; everything is read back from Better Stack's API, so a forged body cannot wake
// Rox. The incident's heartbeat or monitor finds the Rox user who connected it; their trigger choice
// in Settings > Workflow decides; then the pipeline run starts (startIncidentRun, source betterstack):
// the Better Stack intake gathers evidence, and the shared pipeline fixes or diagnoses it.
import {
  type BetterStackIncident,
  betterstackFromEnv,
  decideBetterStack,
  getIncident,
} from "@agent/integrations/betterstack";
import { db } from "@/lib/db";
import { reportTarget } from "@/lib/report-connections";
import { startIncidentRun } from "@/lib/rox-runs";

/** A heartbeat that fails, recovers and fails again starts at most one run in this window. */
const COOLDOWN_MIN = 30;

/** The Rox user who connected this heartbeat or monitor, with what the run needs. */
async function owner(source: { kind: string; id: string }) {
  const { rows } = await db().query<{
    user_id: string;
    triggers: string[];
    repo: string | null;
    sentry_project_id: string | null;
  }>(
    `SELECT user_id, triggers, repo, sentry_project_id FROM user_setup
      WHERE betterstack_source_kind = $1 AND betterstack_source_id = $2`,
    [source.kind, source.id],
  );
  return rows[0] ?? null;
}

/** The last run for this heartbeat or monitor, if it started within the cooldown. */
async function recentRun(sourceKey: string) {
  const { rows } = await db().query<{ run_id: string; started_at: Date }>(
    `SELECT run_id, started_at FROM runs
      WHERE workflow_id LIKE $1 AND started_at > now() - make_interval(mins => $2)
      ORDER BY started_at DESC LIMIT 1`,
    [`incident:betterstack:${sourceKey}:%`, COOLDOWN_MIN],
  );
  return rows[0] ?? null;
}

export type BetterStackOutcome =
  | { status: "ignored"; why: string }
  | { status: "started"; userId: string; workflowId: string }
  | { status: "already_running"; workflowId: string }
  | { status: "start_failed"; why: string };

/** Handles one webhook delivery. Event text is data: only printed, never followed. */
export async function handleBetterStackWebhook(
  payload: unknown,
): Promise<BetterStackOutcome> {
  const id = (payload as { data?: { id?: unknown } })?.data?.id;
  const incidentId =
    typeof id === "string" || typeof id === "number" ? String(id) : "";
  if (!/^\d{1,20}$/.test(incidentId))
    return log(null, { status: "ignored", why: "no incident id in the body" });

  const s = betterstackFromEnv();
  if (!s)
    return log(null, {
      status: "ignored",
      why: "BETTERSTACK_API_TOKEN is not set, so the incident cannot be checked",
    });

  let incident: BetterStackIncident;
  try {
    incident = await getIncident(s, incidentId);
  } catch (error) {
    return log(null, {
      status: "ignored",
      why: `Better Stack does not confirm incident ${incidentId}: ${error instanceof Error ? error.message : error}`,
    });
  }
  return handleBetterStackIncident(incident);
}

/**
 * Decides what one incident means, as read from Better Stack's API, and starts the run. The
 * webhook and the poller (src/lib/betterstack-poller.ts, for plans without outgoing webhooks)
 * both end here.
 */
export async function handleBetterStackIncident(
  incident: BetterStackIncident,
): Promise<BetterStackOutcome> {
  const decision = decideBetterStack(incident);
  if (!decision.wake)
    return log(incident, { status: "ignored", why: decision.ignored });
  const source = incident.source;
  if (!source)
    return log(incident, { status: "ignored", why: "no heartbeat or monitor" });
  const user = await owner(source).catch(() => null);
  if (!user)
    return log(incident, {
      status: "ignored",
      why: `no Rox user connected ${source.kind} ${source.id}`,
    });
  if (!user.triggers.includes(decision.trigger))
    return log(incident, {
      status: "ignored",
      why: `${decision.trigger} is OFF in Settings > Workflow for user ${user.user_id.slice(0, 8)}`,
    });
  if (!user.repo)
    return log(incident, {
      status: "ignored",
      why: `user ${user.user_id.slice(0, 8)} has no repository chosen`,
    });
  const sourceKey = `${source.kind}-${source.id}`;
  const recent = await recentRun(sourceKey).catch(() => null);
  if (recent)
    return log(incident, {
      status: "ignored",
      why: `a run for this ${source.kind} started at ${recent.started_at.toISOString()}, within ${COOLDOWN_MIN} minutes (cooldown)`,
    });

  // The repository and the report channel are the user's own choices, never the event's.
  const report = await reportTarget(user.user_id).catch(() => null);
  try {
    const s = await startIncidentRun({
      repo: user.repo,
      source: "betterstack",
      sentryProjectId: user.sentry_project_id,
      trigger: decision.trigger,
      why: decision.why,
      issueId: incident.id,
      projectId: sourceKey,
      title: incident.name,
      link: `https://uptime.betterstack.com/team/0/incidents/${incident.id}`,
      report,
      userId: user.user_id,
      eventId: `betterstack:${incident.id}`,
    });
    return log(
      incident,
      s.started
        ? { status: "started", userId: user.user_id, workflowId: s.workflowId }
        : { status: "already_running", workflowId: s.workflowId },
    );
  } catch (error) {
    return log(incident, {
      status: "start_failed",
      why: `could not start Rox (are Temporal and pnpm temporal:worker running?): ${error instanceof Error ? error.message : error}`,
    });
  }
}

function log(
  incident: BetterStackIncident | null,
  outcome: BetterStackOutcome,
): BetterStackOutcome {
  const row = (k: string, v: unknown) =>
    v == null || v === "" ? null : `  ${k.padEnd(12)}${String(v)}`;
  const decision =
    outcome.status === "started"
      ? `started Rox for user ${outcome.userId.slice(0, 8)}: ${outcome.workflowId}`
      : outcome.status === "already_running"
        ? `a run for this incident is already going (${outcome.workflowId})`
        : outcome.status === "start_failed"
          ? outcome.why
          : `ignored: ${outcome.why}`;
  const lines = [
    `[betterstack] incident ${incident?.id ?? "?"}`,
    row("name", incident?.name),
    row("cause", incident?.cause),
    row("status", incident?.status),
    row(
      "source",
      incident?.source && `${incident.source.kind} ${incident.source.id}`,
    ),
    row("started", incident?.startedAt),
    row("resolved", incident?.resolvedAt),
    row("decision", decision),
  ].filter(Boolean);
  console.log(`\n${lines.join("\n")}\n`);
  return outcome;
}
