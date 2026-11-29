// Slack Socket Mode: Slack sends @rox mentions, DMs and button presses over a websocket that this
// server opens, so no public URL or tunnel is needed (the Slack side of the Telegram poller).
// Needs SLACK_APP_TOKEN (xapp-, scope connections:write) and Socket Mode on in the Slack app.
// ROX_SLACK_SOCKET=off disables it, for example when the HTTP Request URLs are used instead.
//
// Every envelope is acked at once (Slack retries otherwise); the work runs after the ack through
// the same handlers as the HTTP routes.
import {
  type BlockActions,
  handleMergeButton,
  mergeButton,
} from "./slack-actions";
import { handleSlackMessage } from "./slack-inbound";
import { decideSlackEvent } from "./slack-webhook";

type SocketState = {
  socket?: WebSocket;
  stopped: boolean;
  connecting: boolean;
};

// On globalThis, so a dev reload does not open a second connection.
const shared = globalThis as { roxSlackSocket?: SocketState };

type Envelope = {
  type?: string;
  envelope_id?: string;
  payload?: unknown;
  reason?: string;
};

async function openUrl(token: string): Promise<string> {
  const res = await fetch("https://slack.com/api/apps.connections.open", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    url?: string;
    error?: string;
  };
  if (!json.ok || !json.url)
    throw new Error(
      `apps.connections.open: ${json.error ?? `HTTP ${res.status}`}`,
    );
  return json.url;
}

function onEnvelope(ws: WebSocket, e: Envelope) {
  if (e.envelope_id) ws.send(JSON.stringify({ envelope_id: e.envelope_id }));
  if (e.type === "events_api") {
    const decision = decideSlackEvent(e.payload);
    if (decision.kind === "trigger") {
      console.log(
        `[slack] ${decision.source} event=${decision.eventId} channel=${decision.channel} (socket)`,
      );
      void handleSlackMessage(decision).catch((err) =>
        console.error(
          `[slack] ${decision.eventId}: ${err instanceof Error ? err.message : err}`,
        ),
      );
    }
  } else if (e.type === "interactive") {
    const p = e.payload as BlockActions;
    if (mergeButton(p))
      void handleMergeButton(p).catch((err) =>
        console.error(
          `[slack] merge button: ${err instanceof Error ? err.message : err}`,
        ),
      );
  }
}

async function connect(state: SocketState, token: string) {
  if (state.stopped || state.connecting) return;
  state.connecting = true;
  try {
    const ws = new WebSocket(await openUrl(token));
    state.socket = ws;
    ws.addEventListener("message", (m) => {
      let e: Envelope;
      try {
        e = JSON.parse(String(m.data)) as Envelope;
      } catch {
        return;
      }
      if (e.type === "hello") console.log("[slack] connected (Socket Mode)");
      // Slack rotates connections; it says so first, then closes.
      else if (e.type === "disconnect") ws.close();
      else onEnvelope(ws, e);
    });
    ws.addEventListener("close", () => {
      if (state.socket === ws) state.socket = undefined;
      if (!state.stopped) setTimeout(() => void connect(state, token), 2_000);
    });
    ws.addEventListener("error", () => ws.close());
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.error(`[slack] Socket Mode could not connect: ${why}`);
    // A wrong token or Socket Mode turned off does not fix itself: stop retrying then.
    if (/invalid_auth|not_allowed_token_type|not_authed/.test(why))
      state.stopped = true;
    else setTimeout(() => void connect(state, token), 15_000);
  } finally {
    state.connecting = false;
  }
}

/** Opens the Socket Mode connection once per process, when SLACK_APP_TOKEN is set. */
export function startSlackSocket() {
  if (shared.roxSlackSocket) return;
  const token = process.env.SLACK_APP_TOKEN?.trim();
  if (!token?.startsWith("xapp-") || process.env.ROX_SLACK_SOCKET === "off")
    return;
  if (!process.env.SLACK_BOT_TOKEN?.trim()) return;
  const state: SocketState = { stopped: false, connecting: false };
  shared.roxSlackSocket = state;
  void connect(state, token);
}
