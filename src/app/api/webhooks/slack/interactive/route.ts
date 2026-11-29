// Slack's Interactivity endpoint: the Approve and Reject buttons under a "Merge ...?" message, when
// the Slack app sends them over HTTP (Interactivity & Shortcuts > Request URL =
// <public url>/api/webhooks/slack/interactive). With Socket Mode they arrive over the websocket
// instead (src/lib/slack-socket.ts); both use src/lib/slack-actions.ts. Signed like the events URL.
import { after, NextResponse } from "next/server";
import {
  type BlockActions,
  handleMergeButton,
  mergeButton,
} from "@/lib/slack-actions";
import { validSlackSignature } from "@/lib/slack-webhook";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!secret)
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const body = await request.text();
  if (
    !validSlackSignature(
      body,
      request.headers.get("x-slack-request-timestamp"),
      request.headers.get("x-slack-signature"),
      secret,
    )
  )
    return NextResponse.json({ error: "bad_signature" }, { status: 401 });

  let p: BlockActions;
  try {
    p = JSON.parse(
      new URLSearchParams(body).get("payload") ?? "",
    ) as BlockActions;
  } catch {
    return NextResponse.json({ error: "bad_payload" }, { status: 400 });
  }
  // Slack wants the 200 within 3 s; the decision and the reply happen after it.
  if (mergeButton(p))
    after(() =>
      handleMergeButton(p).catch((e) =>
        console.error(
          `[slack] merge button: ${e instanceof Error ? e.message : e}`,
        ),
      ),
    );
  return new NextResponse(null, { status: 200 });
}
