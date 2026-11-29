// Telegram, both ways: messages to the bot from a linked chat are answered by Rox, and the merge
// approval buttons are handled here. Long polling (getUpdates), so it works on a laptop without a
// public URL. One poller per server process; Telegram allows one reader at a time, so a second
// server (or a webhook set on the bot) makes it stop and say why.
//
// It also keeps the "/start <code>" messages that link a chat (Connections > Telegram): reading
// updates confirms them, so the linking code reads them from here instead of from Telegram.
import {
  type TelegramChat,
  type TelegramUpdate,
  telegramFromEnv,
} from "@agent/integrations/telegram";
import { toTelegramHtml } from "./chat-format";
import { askRox, forgetThread, telegramOwner, webChatLink } from "./inbound";
import { decideMerge } from "./merge-approval";

type Start = { payload: string; chat: TelegramChat; date: number };
type PollerState = {
  offset: number;
  starts: Start[];
  startedAt: number;
  stopped: boolean;
};

// On globalThis, so a dev reload does not start a second poller.
const shared = globalThis as { roxTelegramPoller?: PollerState };

/** Whether this process reads Telegram's updates (then linking reads recentStarts). */
export const telegramPollerActive = () =>
  Boolean(shared.roxTelegramPoller && !shared.roxTelegramPoller.stopped);

/** The "/start <code>" messages of the last 24 hours, newest last. */
export const recentStarts = (): Start[] =>
  (shared.roxTelegramPoller?.starts ?? []).filter(
    (s) => s.date * 1000 > Date.now() - 86_400_000,
  );

const HELP =
  "Ask me about your project: runs, pull requests, errors, uptime. Send /new to start a fresh conversation.";

async function onMessage(
  state: PollerState,
  m: NonNullable<TelegramUpdate["message"]>,
) {
  const telegram = telegramFromEnv();
  if (!telegram) return;
  const send = (html: string) =>
    telegram.sendMessage({ chatId: m.chat.id, html });
  const text = m.text.trim();

  const link = /^\/start(?:@\w+)?\s+([\w-]{1,64})$/.exec(text);
  if (link) {
    state.starts = [
      ...state.starts.slice(-49),
      { payload: link[1] as string, chat: m.chat, date: m.date },
    ];
    await send("Got it. Go back to Rox and finish connecting this chat.");
    return;
  }
  // Messages sent while the server was down are not answered hours later.
  if (m.date * 1000 < state.startedAt - 60_000) return;

  const owner = await telegramOwner(m.chat.id);
  if (!owner) {
    await send(
      "This chat is not linked to Rox. Link it in Rox, under Connections > Telegram.",
    );
    return;
  }
  const threadKey = `telegram:${m.chat.id}`;
  if (/^\/(start|help)\b/.test(text)) return void (await send(HELP));
  if (/^\/new\b/.test(text)) {
    await forgetThread(owner, threadKey);
    await send("Started a fresh conversation. Ask away.");
    return;
  }
  await send("Rox is looking into it…");
  const answer = await askRox({
    userId: owner,
    threadKey,
    chatName: `Telegram · ${m.chat.name}`.slice(0, 120),
    text,
  });
  await send(
    `${toTelegramHtml(answer.text)}\n\n<a href="${webChatLink(answer.chatId)}">Open this chat in Rox</a>`,
  );
}

async function onButton(c: NonNullable<TelegramUpdate["callback"]>) {
  const telegram = telegramFromEnv();
  if (!telegram) return;
  const merge = /^merge:(a|r):([0-9a-f-]{36})$/.exec(c.data);
  if (!merge)
    return void (await telegram.answerCallback(c.id, "Unknown button."));
  // Whose run this is comes from the linked chat, never from the button.
  const owner = await telegramOwner(c.chatId);
  if (!owner)
    return void (await telegram.answerCallback(
      c.id,
      "This chat is not linked to Rox.",
    ));
  const result = await decideMerge({
    userId: owner,
    runId: merge[2] as string,
    approve: merge[1] === "a",
    via: "Telegram",
    by: c.from,
  });
  await telegram.answerCallback(c.id, result.message);
  if (result.ok && c.messageId !== null)
    await telegram.clearButtons(c.chatId, c.messageId).catch(() => {});
  await telegram.sendMessage({
    chatId: c.chatId,
    html: toTelegramHtml(result.message),
  });
}

async function loop(state: PollerState) {
  const telegram = telegramFromEnv();
  if (!telegram) return;
  let quietError = false;
  while (!state.stopped) {
    try {
      const updates = await telegram.updates(
        state.offset,
        25,
        AbortSignal.timeout(35_000),
      );
      quietError = false;
      for (const u of updates) {
        state.offset = u.updateId + 1;
        // Rox can take minutes; the loop keeps reading meanwhile.
        if (u.message)
          void onMessage(state, u.message).catch((e) =>
            console.error(
              `[telegram] message: ${e instanceof Error ? e.message : e}`,
            ),
          );
        if (u.callback)
          void onButton(u.callback).catch((e) =>
            console.error(
              `[telegram] button: ${e instanceof Error ? e.message : e}`,
            ),
          );
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (
        /terminated by other getUpdates|webhook is active|Conflict/i.test(why)
      ) {
        console.error(
          `[telegram] stopped reading messages: ${why}. Another server or a webhook reads this bot.`,
        );
        state.stopped = true;
        return;
      }
      if (!quietError) console.error(`[telegram] polling: ${why}`);
      quietError = true;
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

/** Starts the poller once per process, when a bot token is set (ROX_TELEGRAM_POLL=off disables it). */
export function startTelegramPoller() {
  if (shared.roxTelegramPoller) return;
  if (!telegramFromEnv() || process.env.ROX_TELEGRAM_POLL === "off") return;
  const state: PollerState = {
    offset: 0,
    starts: [],
    startedAt: Date.now(),
    stopped: false,
  };
  shared.roxTelegramPoller = state;
  void loop(state);
  console.log("[telegram] reading messages to the bot (long polling)");
}
