import { slackFromEnv } from "@agent/integrations/slack";
import { after, NextResponse } from "next/server";
import { handleSlackMessage } from "@/lib/slack-inbound";
import { decideSlackEvent, validSlackSignature } from "@/lib/slack-webhook";

export const dynamic = "force-dynamic";

/** Quick readiness check for the Slack webhook endpoint. */
export async function GET() {
  return NextResponse.json({
    ok: true,
    adapter: "slack-webhook",
    agentWired: true,
    configured: {
      appId: process.env.SLACK_APP_ID ?? null,
      signingSecret: Boolean(process.env.SLACK_SIGNING_SECRET),
      botToken: Boolean(process.env.SLACK_BOT_TOKEN),
      appToken: Boolean(process.env.SLACK_APP_TOKEN),
      reportChannelId: process.env.SLACK_REPORT_CHANNEL_ID || null,
    },
  });
}

/**
 * Receives signed Slack Events API requests (`url_verification`, `app_mention`, `message.im`).
 * Mentions and DMs are verified, then answered by Rox in the thread (src/lib/slack-inbound.ts),
 * for the Rox account that connected this workspace.
 */
export async function POST(request: Request) {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const body = await request.text();
  const timestamp = request.headers.get("x-slack-request-timestamp");
  const signature = request.headers.get("x-slack-signature");

  if (!validSlackSignature(body, timestamp, signature, signingSecret)) {
    console.warn(
      "[slack] REJECTED webhook: invalid or expired x-slack-signature",
    );
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });
  }

  // Ignore Slack's automatic HTTP retries so we never reply twice.
  const retryNum = request.headers.get("x-slack-retry-num");
  if (retryNum) {
    return NextResponse.json({ ok: true, duplicateRetry: Number(retryNum) });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }

  const decision = decideSlackEvent(payload);

  if (decision.kind === "url_verification") {
    console.log("[slack] url_verification challenge echoed");
    return NextResponse.json({ challenge: decision.challenge });
  }

  if (decision.kind === "ignored") {
    console.log(`[slack] ignored: ${decision.why}`);
    return NextResponse.json({ ok: true, listened: false, why: decision.why });
  }

  console.log(
    `[slack] ${decision.source} event=${decision.eventId} channel=${decision.channel} thread=${decision.threadTs}`,
  );

  // Slack wants an answer within 3 s; Rox answers in the thread after the response is sent.
  const client = slackFromEnv();
  if (client)
    after(() =>
      handleSlackMessage(decision).catch((err) =>
        console.error(
          `[slack] ${decision.eventId}: ${err instanceof Error ? err.message : err}`,
        ),
      ),
    );

  return NextResponse.json(
    {
      ok: true,
      listened: true,
      source: decision.source,
      eventId: decision.eventId,
      repliedViaBotToken: Boolean(client),
    },
    { status: 202 },
  );
}
