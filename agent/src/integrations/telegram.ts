// Telegram through the Bot API, with the bot token in .env (TELEGRAM_BOT_TOKEN). Shared by the web
// app (connecting a chat) and the pipeline (posting reports). The token never reaches the browser
// and is never logged: errors carry Telegram's description only.
import { createHmac } from "node:crypto";

const API = "https://api.telegram.org";

/** Telegram's limit for one message's text. */
const MAX_TEXT = 4096;

export type TelegramChat = {
  id: string;
  /** A group's title, or the person's name and @username for a direct chat. */
  name: string;
};

export type TelegramClient = {
  getMe(signal?: AbortSignal): Promise<{ username: string; name: string }>;
  /** Recent updates, read once. Fails while a webhook is set (Telegram then pushes instead). */
  startMessages(
    signal?: AbortSignal,
  ): Promise<{ payload: string; chat: TelegramChat; date: number }[]>;
  sendMessage(input: {
    chatId: string;
    html: string;
    /** One row of inline buttons; each press comes back as a callback with its data. */
    buttons?: { text: string; data: string }[];
    signal?: AbortSignal;
  }): Promise<{ chatId: string; messageId: number }>;
  /**
   * Long-polls for new messages and button presses after `offset` (the poller's own loop). Each
   * call confirms everything before `offset`, so Telegram stops resending it.
   */
  updates(
    offset: number,
    timeoutSeconds: number,
    signal?: AbortSignal,
  ): Promise<TelegramUpdate[]>;
  /** Acknowledges a button press, with a short note the user sees. */
  answerCallback(id: string, text: string): Promise<void>;
  /** Removes the buttons under a message (after one was pressed). */
  clearButtons(chatId: string, messageId: number): Promise<void>;
};

export type TelegramUpdate = {
  updateId: number;
  message?: { chat: TelegramChat; text: string; date: number };
  callback?: {
    id: string;
    data: string;
    chatId: string;
    messageId: number | null;
    /** Who pressed it: their name and @username. */
    from: string;
  };
};

const chatName = (c: {
  id: number;
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}) => {
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ");
  return (
    c.title ??
    (`${person}${c.username ? ` (@${c.username})` : ""}`.trim() || String(c.id))
  );
};

type ApiAnswer<T> = { ok: boolean; result?: T; description?: string };

/** Text for Telegram's HTML mode: only these three characters need escaping. */
export function escapeTelegramHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function createTelegramClient(token: string): TelegramClient {
  async function call<T>(
    method: string,
    body: Record<string, unknown> | null,
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    const json = (await res.json().catch(() => null)) as ApiAnswer<T> | null;
    if (!json?.ok || json.result === undefined)
      throw new Error(
        `Telegram ${method} failed: ${json?.description ?? `HTTP ${res.status}`}`,
      );
    return json.result;
  }

  return {
    async getMe(signal) {
      const me = await call<{ username?: string; first_name?: string }>(
        "getMe",
        null,
        signal,
      );
      return { username: me.username ?? "", name: me.first_name ?? "" };
    },
    async startMessages(signal) {
      type Update = {
        message?: {
          text?: string;
          date: number;
          chat: {
            id: number;
            type: string;
            title?: string;
            first_name?: string;
            last_name?: string;
            username?: string;
          };
        };
      };
      const updates = await call<Update[]>(
        "getUpdates",
        { allowed_updates: ["message"], limit: 100 },
        signal,
      );
      return updates.flatMap((u) => {
        const m = u.message;
        const match = /^\/start(?:@\w+)?\s+([\w-]{1,64})$/.exec(
          m?.text?.trim() ?? "",
        );
        if (!m || !match) return [];
        const c = m.chat;
        const person = [c.first_name, c.last_name].filter(Boolean).join(" ");
        const name =
          c.title ??
          (`${person}${c.username ? ` (@${c.username})` : ""}`.trim() ||
            String(c.id));
        return [
          {
            payload: match[1] as string,
            chat: { id: String(c.id), name },
            date: m.date,
          },
        ];
      });
    },
    async sendMessage({ chatId, html, buttons, signal }) {
      const sent = await call<{ message_id: number; chat: { id: number } }>(
        "sendMessage",
        {
          chat_id: chatId,
          text:
            html.length > MAX_TEXT ? `${html.slice(0, MAX_TEXT - 1)}…` : html,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...(buttons?.length
            ? {
                reply_markup: {
                  inline_keyboard: [
                    buttons.map((b) => ({
                      text: b.text,
                      callback_data: b.data,
                    })),
                  ],
                },
              }
            : {}),
        },
        signal,
      );
      return { chatId: String(sent.chat.id), messageId: sent.message_id };
    },
    async updates(offset, timeoutSeconds, signal) {
      type Raw = {
        update_id: number;
        message?: {
          text?: string;
          date: number;
          chat: Parameters<typeof chatName>[0];
        };
        callback_query?: {
          id: string;
          data?: string;
          from: { first_name?: string; last_name?: string; username?: string };
          message?: { message_id: number; chat: { id: number } };
        };
      };
      const raw = await call<Raw[]>(
        "getUpdates",
        {
          offset,
          timeout: timeoutSeconds,
          allowed_updates: ["message", "callback_query"],
        },
        signal,
      );
      return raw.map((u) => {
        const m = u.message;
        const q = u.callback_query;
        return {
          updateId: u.update_id,
          ...(m?.text
            ? {
                message: {
                  chat: { id: String(m.chat.id), name: chatName(m.chat) },
                  text: m.text,
                  date: m.date,
                },
              }
            : {}),
          ...(q?.data && q.message
            ? {
                callback: {
                  id: q.id,
                  data: q.data,
                  chatId: String(q.message.chat.id),
                  messageId: q.message.message_id,
                  from:
                    `${[q.from.first_name, q.from.last_name].filter(Boolean).join(" ")}${q.from.username ? ` (@${q.from.username})` : ""}`.trim() ||
                    "someone",
                },
              }
            : {}),
        };
      });
    },
    async answerCallback(id, text) {
      await call("answerCallbackQuery", {
        callback_query_id: id,
        text: text.slice(0, 190),
      });
    },
    async clearButtons(chatId, messageId) {
      await call("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      });
    },
  };
}

export function telegramFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): TelegramClient | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  return token ? createTelegramClient(token) : null;
}

/**
 * The code in a user's "Start" link (t.me/<bot>?start=<code>). Signed with SESSION_SECRET, so only
 * this server can make it and it names one user; the chat that sends it back is that user's.
 */
export function telegramLinkCode(
  userId: string,
  secret: string = process.env.SESSION_SECRET ?? "",
): string {
  if (!secret) throw new Error("SESSION_SECRET is not set");
  return createHmac("sha256", secret)
    .update(`telegram-link:${userId}`)
    .digest("base64url")
    .slice(0, 32);
}

const ALLOWED_PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

/** A pull request link for a message, only when it really is a GitHub pull request URL. */
export function telegramPrLink(url: string | undefined, label: string): string {
  return url && ALLOWED_PR_URL.test(url)
    ? `<a href="${url}">${escapeTelegramHtml(label)}</a>`
    : "";
}
