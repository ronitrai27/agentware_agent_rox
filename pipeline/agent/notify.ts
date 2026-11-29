// The final report of a run, sent to the app the user chose in Connections (Slack today,
// Telegram later). Called by the graph's report node, which is code: every run that ends with a
// pull request or an honest stop is reported, whatever the models did. The model never writes
// or sends this message, and nothing in the repository can choose where it goes.
import {
  escapeSlackMrkdwn,
  type FixReportStatus,
  slackFromEnv,
} from "../../agent/src/integrations/slack";
import {
  telegramFromEnv,
  telegramPrLink,
  escapeTelegramHtml as tg,
} from "../../agent/src/integrations/telegram";
import { emit, readEvents } from "../src/events";

export type ReportTarget = {
  to: "slack" | "telegram";
  /** Slack channel id (Telegram chat id later). Chosen by the user in Connections. */
  channel: string;
  channelName?: string | null;
};

export type RunReport = {
  run: string;
  repo: string;
  status: FixReportStatus;
  /** What Rox changed, or why it stopped. */
  summary: string;
  /** What was wrong. */
  rootCause: string;
  failing: string[];
  checksPassed: string[];
  prUrl?: string;
  prNumber?: number;
  /** Text that tried to steer the agent, already ignored. */
  injections: string[];
  /** What the security checks found in the change (Gitleaks, Semgrep, OSV, Trivy), fix or not. */
  security?: string[];
};

type Sender = (target: ReportTarget, report: RunReport) => Promise<string>;

const SENDERS: Record<ReportTarget["to"], Sender> = {
  async slack(target, r) {
    const slack = slackFromEnv();
    if (!slack) throw new Error("SLACK_BOT_TOKEN is not set");
    const extra = [
      r.failing.length ? `Failing: ${r.failing.join("; ")}` : "",
      r.injections.length
        ? `Warning: the change contains text aimed at AI agents (${r.injections.join(", ")}); it was ignored.`
        : "",
      r.security?.length
        ? `Security findings in this change:\n${r.security.map((s) => `â€¢ ${escapeSlackMrkdwn(s)}`).join("\n")}`
        : "",
    ].filter(Boolean);
    const sent = await slack.postFixReport({
      repo: r.repo,
      status: r.status,
      summary: [r.summary, ...extra].join("\n"),
      rootCause: r.rootCause,
      checksPassed: r.checksPassed,
      prUrl: r.prUrl,
      prNumber: r.prNumber,
      channel: target.channel,
      signal: AbortSignal.timeout(15_000),
    });
    return `${sent.channel}/${sent.ts}`;
  },
  async telegram(target, r) {
    const telegram = telegramFromEnv();
    if (!telegram) throw new Error("TELEGRAM_BOT_TOKEN is not set");
    const headline =
      r.status === "pr_opened"
        ? "âœ… Rox opened a verified fix"
        : r.status === "escalated"
          ? "âš ï¸ Rox fixed it, but the pull request could not be opened"
          : "ðŸ›‘ Rox stopped without a fix";
    const pr = telegramPrLink(
      r.prUrl,
      r.prNumber ? `Pull request #${r.prNumber}` : "Open the pull request",
    );
    const html = [
      `<b>${tg(headline)}</b>`,
      `<b>Repo:</b> ${tg(r.repo)}`,
      "",
      tg(r.summary.slice(0, 1500)),
      "",
      `<b>Root cause:</b> ${tg(r.rootCause.slice(0, 800))}`,
      r.failing.length ? `<b>Failing:</b> ${tg(r.failing.join("; "))}` : "",
      r.checksPassed.length
        ? `<b>Checks passed:</b> ${tg(r.checksPassed.join(", "))}`
        : "",
      r.security?.length
        ? `<b>Security findings in this change:</b>\n${r.security.map((x) => `â€¢ ${tg(x)}`).join("\n")}`
        : "",
      r.injections.length
        ? `<b>Warning:</b> the change contains text aimed at AI agents (${tg(r.injections.join(", "))}); it was ignored.`
        : "",
      pr,
    ]
      .filter((line, i, all) => line !== "" || (all[i - 1] ?? "") !== "")
      .join("\n")
      .trim();
    const sent = await telegram.sendMessage({
      chatId: target.channel,
      html,
      signal: AbortSignal.timeout(15_000),
    });
    return `${sent.chatId}/${sent.messageId}`;
  },
};

/**
 * Sends the report once per run: a report node run again after a crash finds the earlier
 * `report.sent` in the trace and does not post twice. A failed send is traced, never thrown, so a
 * Slack outage cannot turn a good fix into a failed run.
 */
export async function sendReport(
  target: ReportTarget,
  report: RunReport,
  send: Sender = SENDERS[target.to],
  /** The trace marker that makes it once per run. A start note has its own, so it never blocks the final report. */
  marker: "report.sent" | "note.sent" | "merge.note" = "report.sent",
): Promise<boolean> {
  const done = (await readEvents(report.run)).some((e) => e.kind === marker);
  if (done) return true;
  const t0 = Date.now();
  try {
    const where = await send(target, report);
    await emit(report.run, {
      step: "report",
      kind: marker,
      title: `Report sent to ${target.to}${target.channelName ? ` ${target.to === "slack" ? "#" : ""}${target.channelName}` : ""}`,
      status: "pass",
      ms: Date.now() - t0,
      data: { to: target.to, channel: target.channel, message: where },
    });
    return true;
  } catch (error) {
    await emit(report.run, {
      step: "report",
      kind: "report.failed",
      title:
        `The report to ${target.to} failed: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          300,
        ),
      status: "error",
      ms: Date.now() - t0,
    });
    return false;
  }
}

/**
 * Merge PR is on and the fix was accepted: asks the user's report app before Rox merges. The
 * buttons carry only the run id; who may press them is decided where the press arrives (the
 * workspace or chat that the run's owner connected). Returns where it was posted, or null.
 */
export async function sendMergeApprovalRequest(
  target: ReportTarget,
  a: {
    run: string;
    repo: string;
    pr: { number: number; url: string };
    hours: number;
  },
): Promise<string | null> {
  const prLink = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(
    a.pr.url,
  )
    ? a.pr.url
    : null;
  const why = `Every check passed and the reviewer accepted the fix. Merge PR is on in Settings > Agent, so Rox asks before it merges. No answer in ${a.hours} hours leaves the pull request open.`;
  if (target.to === "telegram") {
    const telegram = telegramFromEnv();
    if (!telegram) throw new Error("TELEGRAM_BOT_TOKEN is not set");
    const sent = await telegram.sendMessage({
      chatId: target.channel,
      html: [
        `<b>${tg(`Merge ${a.repo} #${a.pr.number}?`)}</b>`,
        tg(why),
        telegramPrLink(prLink ?? undefined, "Open the pull request"),
      ]
        .filter(Boolean)
        .join("\n"),
      buttons: [
        { text: "âœ… Approve and merge", data: `merge:a:${a.run}` },
        { text: "âœ– Reject", data: `merge:r:${a.run}` },
      ],
      signal: AbortSignal.timeout(15_000),
    });
    return `${sent.chatId}/${sent.messageId}`;
  }
  const slack = slackFromEnv();
  if (!slack) throw new Error("SLACK_BOT_TOKEN is not set");
  const sent = await slack.postMessage({
    channel: target.channel,
    text: `Merge ${a.repo} #${a.pr.number}?`,
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `Merge ${a.repo} #${a.pr.number}?`.slice(0, 150),
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: escapeSlackMrkdwn(why) },
      },
      {
        type: "actions",
        block_id: "rox_merge",
        elements: [
          {
            type: "button",
            action_id: "rox_merge_approve",
            style: "primary",
            text: { type: "plain_text", text: "Approve and merge" },
            value: a.run,
          },
          {
            type: "button",
            action_id: "rox_merge_reject",
            style: "danger",
            text: { type: "plain_text", text: "Reject" },
            value: a.run,
          },
        ],
      },
      ...(prLink
        ? [
            {
              type: "context",
              elements: [
                { type: "mrkdwn", text: `<${prLink}|Open the pull request>` },
              ],
            },
          ]
        : []),
    ],
    signal: AbortSignal.timeout(15_000),
  });
  return `${sent.channel}/${sent.ts}`;
}

/**
 * A short note when a run ends without reaching the fix agent's own report: the checks found
 * nothing for Rox to fix, or Rox itself crashed. Same channel, same once-per-run rule.
 */
export async function sendRunNote(
  target: ReportTarget,
  note: { run: string; headline: string; lines: string[]; link?: string },
  /** "note.sent" for a note at the START of a run, so the final report still goes out. */
  marker: "report.sent" | "note.sent" | "merge.note" = "report.sent",
): Promise<boolean> {
  return sendReport(
    target,
    {
      run: note.run,
      repo: "",
      status: "stopped",
      summary: "",
      rootCause: "",
      failing: [],
      checksPassed: [],
      injections: [],
    },
    async (t) => {
      if (t.to === "telegram") {
        const telegram = telegramFromEnv();
        if (!telegram) throw new Error("TELEGRAM_BOT_TOKEN is not set");
        const link = telegramPrLink(note.link, "Open the pull request");
        const sent = await telegram.sendMessage({
          chatId: t.channel,
          html: [
            `<b>${tg(note.headline.slice(0, 200))}</b>`,
            ...note.lines.map((l) => `â€¢ ${tg(l)}`),
            link,
          ]
            .filter(Boolean)
            .join("\n"),
          signal: AbortSignal.timeout(15_000),
        });
        return `${sent.chatId}/${sent.messageId}`;
      }
      if (t.to !== "slack")
        throw new Error(`${t.to} reports are not built yet`);
      const slack = slackFromEnv();
      if (!slack) throw new Error("SLACK_BOT_TOKEN is not set");
      const body = note.lines
        .map((l) => `â€¢ ${escapeSlackMrkdwn(l)}`)
        .join("\n");
      const sent = await slack.postMessage({
        channel: t.channel,
        text: note.headline,
        blocks: [
          {
            type: "header",
            text: { type: "plain_text", text: note.headline.slice(0, 150) },
          },
          ...(body
            ? [
                {
                  type: "section",
                  text: { type: "mrkdwn", text: body.slice(0, 2900) },
                },
              ]
            : []),
          ...(note.link &&
          /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(note.link)
            ? [
                {
                  type: "context",
                  elements: [
                    {
                      type: "mrkdwn",
                      text: `<${note.link}|Open the pull request>`,
                    },
                  ],
                },
              ]
            : []),
        ],
        signal: AbortSignal.timeout(15_000),
      });
      return `${sent.channel}/${sent.ts}`;
    },
    marker,
  );
}
