// Talking to Rox from Slack and Telegram: one message in, one answer out. Shared by both channels.
//
// A message goes through exactly what the web chat does (rox().startTurn): the same input guard,
// model, read-only tools, budget and audit log. Each Slack thread or Telegram chat continues one Rox
// chat, so follow-ups keep their context, and the chat also shows in the web history.
//
// Who the message belongs to is decided by code from the workspace or chat id (the Rox account
// that connected it), never from the message text.
import { BusyError } from "@agent/rox";
import { db, withUser } from "./db";
import { rox } from "./rox";
import { createSession, listEvents, listTurns } from "./sessions";
import { recordAudit } from "./users";

/** A turn may run up to Settings > Agent's time limit (5 minutes by default), plus some room. */
const WAIT_MS = 6.5 * 60_000;
const POLL_MS = 1_500;

export type InboundAnswer = {
  status: "completed" | "failed" | "stopped" | "busy" | "timeout";
  /** Rox's answer, or why there is none, in plain Markdown. */
  text: string;
  chatId: string;
};

/** The Rox accounts that connected this Slack workspace, each with its report channel. */
export async function slackOwners(
  team: string,
): Promise<{ userId: string; channelId: string }[]> {
  const { rows } = await db().query<{ user_id: string; channel_id: string }>(
    "SELECT user_id, channel_id FROM rox_slack_owners($1)",
    [team],
  );
  return rows.map((r) => ({ userId: r.user_id, channelId: r.channel_id }));
}

/** The Rox account that linked this Telegram chat, or null. */
export async function telegramOwner(chat: string): Promise<string | null> {
  const { rows } = await db().query<{ owner: string | null }>(
    "SELECT rox_telegram_owner($1) AS owner",
    [chat],
  );
  return rows[0]?.owner ?? null;
}

/** The Rox chat a thread continues; a new one, named for the thread, the first time. */
async function chatFor(
  userId: string,
  threadKey: string,
  name: string,
): Promise<string> {
  const found = await withUser(userId, (c) =>
    c.query<{ session_id: string }>(
      "SELECT session_id FROM inbound_threads WHERE user_id = $1 AND thread_key = $2",
      [userId, threadKey],
    ),
  );
  if (found.rows[0]) return found.rows[0].session_id;
  const chat = await createSession(userId, name);
  await withUser(userId, (c) =>
    c.query(
      `INSERT INTO inbound_threads (user_id, thread_key, session_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, thread_key) DO NOTHING`,
      [userId, threadKey, chat.id],
    ),
  );
  return chat.id;
}

/** Starts a fresh Rox chat for this thread next time (Telegram's /new). */
export async function forgetThread(userId: string, threadKey: string) {
  await withUser(userId, (c) =>
    c.query(
      "DELETE FROM inbound_threads WHERE user_id = $1 AND thread_key = $2",
      [userId, threadKey],
    ),
  );
}

/** Sends one message to Rox and waits for its answer. Never throws for a failed turn. */
export async function askRox(o: {
  userId: string;
  threadKey: string;
  /** The Rox chat's name, the first time: "Slack · #alerts", "Telegram · Alice". */
  chatName: string;
  text: string;
}): Promise<InboundAnswer> {
  const chatId = await chatFor(o.userId, o.threadKey, o.chatName);
  // The audit log notes where the message came from ("slack" or "telegram"); the turn itself is
  // audited like any web chat turn.
  await recordAudit({
    userId: o.userId,
    actor: o.threadKey.split(":")[0] ?? "inbound",
    type: "chat.inbound",
    data: { chatId },
  });
  let turnId: string;
  try {
    ({ turnId } = await rox().startTurn(o.userId, chatId, o.text));
  } catch (error) {
    if (error instanceof BusyError)
      return {
        status: "busy",
        chatId,
        text: "Rox is still answering the last message here. Ask again once it has replied.",
      };
    throw error;
  }

  // The turn runs on its own (like a web chat turn); its end is read from the database.
  const deadline = Date.now() + WAIT_MS;
  let status: InboundAnswer["status"] = "timeout";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const turn = (await listTurns(o.userId, chatId)).find(
      (t) => t.id === turnId,
    );
    if (turn && turn.status !== "running") {
      status = turn.status;
      break;
    }
  }

  const events = (
    await listEvents(o.userId, chatId, {
      limit: 1000,
      types: ["assistant.message", "agent.error"],
    })
  ).filter((e) => e.turnId === turnId);
  const answers = events
    .filter((e) => e.type === "assistant.message")
    .map((e) => String(e.data.text ?? "").trim())
    .filter(Boolean);
  const error = events.find((e) => e.type === "agent.error");
  const errorText = error
    ? `${String(error.data.message ?? "Rox could not answer.")}${error.data.hint ? `\n${String(error.data.hint)}` : ""}`
    : "";
  // The last message is the answer; earlier ones are Rox saying what it is about to check.
  const text =
    answers.at(-1) ??
    (errorText ||
      (status === "timeout"
        ? "Rox is taking longer than usual. The answer will be in the Rox chat."
        : "Rox finished without an answer."));
  return {
    status,
    chatId,
    text: errorText && answers.length ? `${text}\n\n${errorText}` : text,
  };
}

/** A link to the same chat in the web app, for the full trace. */
export function webChatLink(chatId: string): string {
  const base = (process.env.APP_URL?.trim() || "http://localhost:3000").replace(
    /\/$/,
    "",
  );
  return `${base}/home?chat=${chatId}`;
}
