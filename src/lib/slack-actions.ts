// Slack's merge approval buttons, however they arrive (the Interactivity URL or Socket Mode).
//
// The button carries only a run id. Whose run it is comes from the workspace (the Rox account that
// connected it) and is checked again by decideMerge; the button text never decides anything.
import { slackOwners } from "./inbound";
import { decideMerge } from "./merge-approval";
import { getRun } from "./runs";

export type BlockActions = {
  type?: string;
  team?: { id?: string };
  user?: { id?: string; name?: string; username?: string };
  response_url?: string;
  actions?: { action_id?: string; value?: string }[];
};

const RUN_ID = /^[0-9a-f-]{36}$/;

/** A merge button press, or null when the payload is something else. */
export function mergeButton(
  p: BlockActions,
): { runId: string; approve: boolean; team: string } | null {
  const action = p.actions?.[0];
  const approve = action?.action_id === "rox_merge_approve";
  if (
    p.type !== "block_actions" ||
    (!approve && action?.action_id !== "rox_merge_reject") ||
    !RUN_ID.test(action?.value ?? "") ||
    !p.team?.id
  )
    return null;
  return { runId: action?.value as string, approve, team: p.team.id };
}

/** Decides the merge and replaces the question (and its buttons) with the outcome. */
export async function handleMergeButton(p: BlockActions): Promise<void> {
  const b = mergeButton(p);
  if (!b) return;
  const by = p.user?.name ?? p.user?.username ?? "someone";
  let message =
    "This workspace is not connected to the Rox account of that run.";
  for (const owner of await slackOwners(b.team)) {
    if (!(await getRun(owner.userId, b.runId).catch(() => null))) continue;
    message = (
      await decideMerge({
        userId: owner.userId,
        runId: b.runId,
        approve: b.approve,
        via: "Slack",
        by,
      })
    ).message;
    break;
  }
  // Only Slack's own hooks URL is ever called back.
  if (p.response_url?.startsWith("https://hooks.slack.com/"))
    await fetch(p.response_url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replace_original: true, text: message }),
    }).catch(() => {});
}
