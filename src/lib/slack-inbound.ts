// @rox mentions and direct messages in Slack, answered by Rox in the thread. The route acks Slack
// at once (Slack wants an answer within 3 s) and this runs after the response.
import { slackFromEnv } from "@agent/integrations/slack";
import { toSlack } from "./chat-format";
import { askRox, slackOwners, webChatLink } from "./inbound";
import type { SlackDecision } from "./slack-webhook";

type Trigger = Extract<SlackDecision, { kind: "trigger" }>;

// Slack can deliver one event twice; on globalThis so a dev reload keeps the memory.
const store = globalThis as { roxSlackSeen?: Set<string> };
if (!store.roxSlackSeen) store.roxSlackSeen = new Set<string>();
const seen = store.roxSlackSeen;

export async function handleSlackMessage(d: Trigger): Promise<void> {
  if (seen.has(d.eventId)) return;
  seen.add(d.eventId);
  if (seen.size > 2_000) seen.clear();

  const slack = slackFromEnv();
  if (!slack) return;
  const reply = (text: string) =>
    slack.replyInThread({ channel: d.channel, threadTs: d.threadTs, text });

  // Whose Rox this is comes from the workspace, never from the message.
  const owners = d.teamId ? await slackOwners(d.teamId) : [];
  const owner =
    owners.length === 1
      ? owners[0]
      : owners.find((o) => o.channelId === d.channel);
  if (!owner) {
    await reply(
      owners.length
        ? "Several Rox accounts use this workspace. Mention @rox in the channel your account reports to."
        : "This Slack workspace is not connected to Rox yet. Connect it in Rox, under Connections > Slack.",
    );
    return;
  }
  if (!d.prompt) {
    await reply(
      "Ask me something, for example: what failed in the last 24 hours?",
    );
    return;
  }

  await slack
    .addReaction({ channel: d.channel, timestamp: d.ts, name: "eyes" })
    .catch(() => {});
  const holder = await reply("Rox is looking into it…");
  try {
    const answer = await askRox({
      userId: owner.userId,
      threadKey: `slack:${d.teamId}:${d.channel}:${d.threadTs}`,
      chatName: d.source === "dm" ? "Slack · direct message" : "Slack · thread",
      text: d.prompt,
    });
    await slack.updateMessage({
      channel: holder.channel,
      ts: holder.ts,
      text: `${toSlack(answer.text)}\n\n<${webChatLink(answer.chatId)}|Open this chat in Rox>`,
    });
  } catch (error) {
    console.error(
      `[slack] could not answer ${d.eventId}: ${error instanceof Error ? error.message : error}`,
    );
    await slack
      .updateMessage({
        channel: holder.channel,
        ts: holder.ts,
        text: "Rox could not answer this one. Try again in a moment.",
      })
      .catch(() => {});
  }
}
