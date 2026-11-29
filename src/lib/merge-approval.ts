// The human in "Merge PR": Approve or Reject a run that waits to merge its fix. One function for
// every place the answer can come from (the run sheet, Slack's buttons, Telegram's buttons).
//
// Code checks that the run belongs to this Rox account and is really waiting, then signals the
// run's Temporal workflow; the workflow itself ignores anything but the first answer to the
// question it asked, and only its own code merges.
import { Client, Connection } from "@temporalio/client";
import { withUser } from "./db";
import { getRun } from "./runs";
import { recordAudit } from "./users";

const ADDRESS = process.env.TEMPORAL_ADDRESS ?? "127.0.0.1:7233";
const NAMESPACE = process.env.TEMPORAL_NAMESPACE ?? "default";

const DECIDED = [
  "merge.rejected",
  "merge.expired",
  "pr.merged",
  "pr.merge_failed",
];

/** The open merge question of a run: its pull request, or null when it is not waiting. */
export async function pendingMerge(
  userId: string,
  runId: string,
): Promise<{ number: number; url: string; until: string } | null> {
  return withUser(userId, async (c) => {
    const { rows } = await c.query<{
      kind: string;
      data: { number?: number; url?: string; until?: string } | null;
    }>(
      `SELECT e.kind, e.data FROM run_events e JOIN runs r ON r.run_id = e.run_id
        WHERE r.user_id = $1 AND e.run_id = $2 AND r.finished_at IS NULL
          AND e.kind = ANY($3::text[])
        ORDER BY e.seq DESC LIMIT 1`,
      [userId, runId, ["merge.awaiting", ...DECIDED]],
    );
    const last = rows[0];
    return last?.kind === "merge.awaiting" && last.data?.number && last.data.url
      ? {
          number: last.data.number,
          url: last.data.url,
          until: last.data.until ?? "",
        }
      : null;
  });
}

export async function decideMerge(o: {
  userId: string;
  runId: string;
  approve: boolean;
  /** "the run sheet", "Slack" or "Telegram". */
  via: string;
  /** Who pressed it, as that place names them. */
  by: string;
}): Promise<{ ok: boolean; message: string }> {
  const run = await getRun(o.userId, o.runId).catch(() => null);
  if (!run) return { ok: false, message: "No such run for this account." };
  const pending = await pendingMerge(o.userId, o.runId);
  if (!pending)
    return {
      ok: false,
      message: "This run is not waiting for a merge decision any more.",
    };
  const connection = await Connection.connect({ address: ADDRESS });
  try {
    const client = new Client({ connection, namespace: NAMESPACE });
    await client.workflow
      .getHandle(run.workflowId, run.id)
      .signal("mergeDecision", { approve: o.approve, by: o.by, via: o.via });
  } catch (error) {
    console.error(
      `[merge] could not reach the run ${o.runId}: ${error instanceof Error ? error.message : error}`,
    );
    return {
      ok: false,
      message: "The run could not be reached. Is the pipeline worker running?",
    };
  } finally {
    await connection.close();
  }
  await recordAudit({
    userId: o.userId,
    actor: `${o.via}:${o.by}`.slice(0, 120),
    type: o.approve ? "merge.approved" : "merge.rejected",
    verdict: "INFO",
    data: { runId: o.runId, pr: pending.number, via: o.via },
  });
  return {
    ok: true,
    message: o.approve
      ? `Approved by ${o.by}: Rox is merging pull request #${pending.number} now.`
      : `Rejected by ${o.by}: pull request #${pending.number} stays open.`,
  };
}
