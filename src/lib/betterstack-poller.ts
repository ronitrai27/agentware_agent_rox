// Polls Better Stack for incidents once a minute, for plans that cannot send outgoing webhooks
// (Better Stack's free plan). Plain HTTP, no model: it costs nothing. Every new incident on a
// connected heartbeat or monitor goes through the same decision as the webhook
// (handleBetterStackIncident). Only incidents seen for the first time count, so one incident
// is handled once; resolved ones are not acted on.
import {
  betterstackFromEnv,
  listIncidents,
} from "@agent/integrations/betterstack";
import { db } from "@/lib/db";
import { handleBetterStackIncident } from "@/lib/webhooks/betterstack";

const EVERY_MS = 60_000;

type PollerState = {
  timer?: NodeJS.Timeout;
  seen: Set<string>;
  /** Incidents that started before this are not new (they were going on before Rox started). */
  since: number;
  running: boolean;
};

// On globalThis, so a dev reload does not start a second poller.
const shared = globalThis as { roxBetterStackPoller?: PollerState };

/** The heartbeats and monitors some Rox user connected. Empty means nothing to poll. */
async function connectedSources(): Promise<Set<string>> {
  const { rows } = await db().query<{ kind: string; id: string }>(
    `SELECT betterstack_source_kind AS kind, betterstack_source_id AS id
       FROM user_setup WHERE betterstack_source_id IS NOT NULL`,
  );
  return new Set(rows.map((r) => `${r.kind}:${r.id}`));
}

async function poll(state: PollerState) {
  if (state.running) return; // the last poll is still going
  state.running = true;
  try {
    const s = betterstackFromEnv();
    if (!s) return;
    const sources = await connectedSources();
    if (sources.size === 0) return; // nobody connected Better Stack: no request at all
    // From yesterday (UTC), so an incident just after midnight is not missed.
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const incidents = await listIncidents(s, from);
    for (const incident of incidents) {
      if (state.seen.has(incident.id)) continue;
      state.seen.add(incident.id);
      if (!incident.source) continue;
      if (!sources.has(`${incident.source.kind}:${incident.source.id}`))
        continue;
      const started = incident.startedAt ? Date.parse(incident.startedAt) : 0;
      if (started < state.since) continue;
      await handleBetterStackIncident(incident);
    }
  } catch (error) {
    console.warn(
      `[betterstack] poll failed: ${error instanceof Error ? error.message : error}`,
    );
  } finally {
    state.running = false;
  }
}

/** Starts polling once per server. Off when BETTERSTACK_API_TOKEN is not set. */
export function startBetterStackPoller() {
  if (!betterstackFromEnv()) {
    console.log(
      "[betterstack] BETTERSTACK_API_TOKEN is not set, so incidents are not polled.",
    );
    return;
  }
  if (shared.roxBetterStackPoller) return;
  const state: PollerState = {
    seen: new Set(),
    // Two minutes back, so an incident that started while the server was starting still counts.
    since: Date.now() - 2 * EVERY_MS,
    running: false,
  };
  shared.roxBetterStackPoller = state;
  state.timer = setInterval(() => void poll(state), EVERY_MS);
  state.timer.unref();
  void poll(state);
  console.log("[betterstack] polling incidents every 60s");
}
