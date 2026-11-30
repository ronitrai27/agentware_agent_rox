// Rox, in this process: one compiled graph, the turns that are running, and the live feed the
// browser follows. The Next.js routes call these functions directly; there is no second server.
import { EventEmitter, on } from "node:events";
import {
  type BaseMessage,
  HumanMessage,
  RemoveMessage,
} from "@langchain/core/messages";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { priceOf } from "../../src/lib/models";
import { agentDatabaseUrl, need } from "./config";
import { createDb } from "./db";
import { readCompaction, scheduleCompaction } from "./graph/compaction";
import {
  DEFAULT_LIMITS,
  EVENT,
  type Limits,
  type LiveEvent,
} from "./graph/events";
import { buildRoxGraph, type Turn } from "./graph/graph";
import {
  type ModelFactory,
  ModelUnavailable,
  savedKeyModels,
} from "./graph/models";
import { runTurn } from "./graph/run";
import { createDockerClient, type DockerClient } from "./integrations/docker";
import { type GithubClient, githubFromEnv } from "./integrations/github";
import {
  createStore,
  NotFoundError,
  type Store,
  type StoredEvent,
} from "./store/sessions";
import { serverTimeZone, validTimeZone } from "./time";

export { NotFoundError };

/** A turn is already running in this chat. */
export class BusyError extends Error {}

export type RoxDeps = {
  store: Store;
  github: GithubClient | null;
  docker: DockerClient;
  models: ModelFactory;
  checkpointer: BaseCheckpointSaver;
  limits?: Partial<Limits>;
};

export type ChatMessage =
  | LiveEvent
  | { kind: "ready"; running: boolean; lastSeq: number };

export function createRox(deps: RoxDeps) {
  const graph = buildRoxGraph(deps.checkpointer);
  const { store } = deps;
  const running = new Map<string, AbortController>();
  /** The running turns of each user: together they share the day's budget. */
  const spending = new Map<string, Set<Turn>>();
  const feed = new EventEmitter().setMaxListeners(0);
  /** The last time zone each user's browser sent, for turns that come without one (Slack, Telegram). */
  const zones = new Map<string, string>();

  /** The subagent model from the setup guide. Any problem with it falls back to the main model. */
  async function subagentModel(userId: string, outputCap: number) {
    try {
      const id = (await store.getSetup(userId))?.subagent;
      return id
        ? { model: await deps.models(userId, id, outputCap), modelId: id }
        : null;
    } catch {
      return null;
    }
  }

  async function execute(
    userId: string,
    sessionId: string,
    turnId: string,
    modelId: string | null,
    text: string,
    signal: AbortSignal,
    timeZone: string,
  ) {
    const live = (event: LiveEvent) => void feed.emit(sessionId, event);
    let turn: Turn | undefined;
    try {
      if (!modelId)
        throw new ModelUnavailable(
          "No model was chosen in the setup guide.",
          "Choose a main model in the setup guide, then send your message again.",
        );
      const mine = spending.get(userId) ?? new Set<Turn>();
      spending.set(userId, mine);
      /** Read fresh each time, so a lowered budget counts at once. */
      const left = async () => {
        const now = await store.getConfig(userId);
        let live = 0;
        for (const t of mine) live += t.spentUsd + t.pendingUsd;
        return {
          config: now.config,
          usd: Math.max(1, now.config.dayBudgetUsd) - live,
        };
      };
      const { config, usd } = await left();
      if (usd < 0.01)
        throw new ModelUnavailable(
          `The budget of $${config.dayBudgetUsd.toFixed(2)} per run is used up.`,
          "Raise it in Settings > Agent.",
        );
      // One answer may use at most a quarter of what is left, so a small budget still allows steps.
      const outputCap = Math.min(
        8_000,
        Math.max(
          500,
          Math.floor((usd * 0.25 * 1_000_000) / priceOf(modelId).output),
        ),
      );
      const current: Turn = {
        userId,
        sessionId,
        turnId,
        store,
        github: deps.github,
        docker: deps.docker,
        timeZone,
        model: await deps.models(userId, modelId, outputCap),
        modelId,
        subagent: await subagentModel(userId, outputCap),
        outputCap,
        config,
        limits: {
          ...DEFAULT_LIMITS,
          maxWallMs: config.maxMinutes * 60_000,
          ...deps.limits,
        },
        spentUsd: 0,
        pendingUsd: 0,
        reserve: async (worst) => {
          const { usd: leftUsd } = await left();
          const ok = worst <= leftUsd;
          if (ok) current.pendingUsd = worst;
          return { ok, leftUsd };
        },
        modelCalls: 0,
        toolCalls: 0,
        // One small read; a failed read only means the full history is sent.
        compaction: await readCompaction(store, userId, sessionId).catch(
          () => null,
        ),
      };
      turn = current;
      mine.add(turn);
      await runTurn(graph, turn, { text, signal, live });
      // After the answer, detached: never blocks this chat, the next message or the graph.
      scheduleCompaction({
        store,
        userId,
        sessionId,
        turnId,
        messages: async () =>
          ((await graph.getState({ configurable: { thread_id: sessionId } }))
            .values?.messages ?? []) as BaseMessage[],
      });
    } catch (error) {
      // The turn could not even start (no model, no key). Say so in the chat, in plain words.
      const known = error instanceof ModelUnavailable ? error : null;
      const message =
        known?.message ??
        `Rox could not start: ${error instanceof Error ? error.message.slice(0, 300) : "unknown problem"}`;
      const record = async (type: string, data: Record<string, unknown>) =>
        live({
          kind: "event",
          event: await store.appendEvent(userId, sessionId, {
            type,
            data,
            turnId,
          }),
        });
      try {
        await record(EVENT.userMessage, { text });
        await record(EVENT.agentError, {
          message,
          kind: known ? "setup" : "internal",
          ...(known ? { hint: known.hint } : {}),
        });
        await store.finishTurn(userId, turnId, {
          status: "failed",
          error: message,
        });
      } catch {
        // the log itself is down; nothing more can be said
      }
      live({ kind: "turn", turnId, status: "failed" });
    } finally {
      if (turn) spending.get(userId)?.delete(turn);
    }
  }

  return {
    graph,
    github: deps.github,
    store,

    /** Starts a turn and returns at once; the turn keeps running if the browser goes away. */
    async startTurn(
      userId: string,
      sessionId: string,
      text: string,
      /** The browser's IANA zone. Anything invalid is ignored. */
      timeZone?: unknown,
    ) {
      const sent = validTimeZone(timeZone);
      if (sent) zones.set(userId, sent);
      const zone = sent ?? zones.get(userId) ?? serverTimeZone();
      const chat = await store.getSession(userId, sessionId);
      if (!chat) throw new NotFoundError();
      if (running.has(sessionId)) throw new BusyError();
      const controller = new AbortController();
      running.set(sessionId, controller);
      try {
        // Anything still 'running' in the database is left over from a crash.
        await store.failStaleTurns(userId, sessionId);
        if (chat.name === "New chat")
          await store.renameSession(
            userId,
            sessionId,
            text.replace(/\s+/g, " ").slice(0, 60),
          );
        const modelId = (await store.getSetup(userId))?.orchestrator ?? null;
        const turn = await store.startTurn(userId, sessionId, modelId);
        void execute(
          userId,
          sessionId,
          turn.id,
          modelId,
          text,
          controller.signal,
          zone,
        ).finally(() => running.delete(sessionId));
        return { turnId: turn.id };
      } catch (error) {
        running.delete(sessionId);
        throw error;
      }
    },

    /** Presses stop. False if nothing was running. */
    async stop(userId: string, sessionId: string) {
      if (!(await store.getSession(userId, sessionId)))
        throw new NotFoundError();
      const controller = running.get(sessionId);
      controller?.abort();
      return controller !== undefined;
    },

    /**
     * Rewinds the conversation to just before `turnId`: drops `turnId` (and any turns after it)
     * from LangGraph memory and appends a `turn.rewound` event so the UI removes them while the
     * audit log and token spend stay intact. Returns the prompt text of `turnId` for editing.
     */
    async rewind(userId: string, sessionId: string, turnId: string) {
      if (!(await store.getSession(userId, sessionId)))
        throw new NotFoundError();
      if (running.has(sessionId)) throw new BusyError();
      const lock = new AbortController();
      running.set(sessionId, lock);
      try {
        const all: StoredEvent[] = [];
        for (let afterSeq = 0; ; ) {
          const page = await store.listEvents(userId, sessionId, {
            afterSeq,
            limit: 1000,
          });
          all.push(...page);
          if (page.length < 1000) break;
          afterSeq = page[page.length - 1].seq;
        }
        const visible: {
          turnId: string;
          text: string;
          reachedGraph: boolean;
        }[] = [];
        for (const e of all) {
          if (e.type === EVENT.turnRewound) {
            const drop = String(e.data.turnId ?? "");
            const idx = visible.findIndex((t) => t.turnId === drop);
            if (idx >= 0) visible.splice(idx);
            continue;
          }
          if (e.type === EVENT.userMessage && e.turnId) {
            visible.push({
              turnId: e.turnId,
              text: String(e.data.text ?? ""),
              reachedGraph: false,
            });
            continue;
          }
          if (
            e.type === EVENT.toolCompleted &&
            e.data.name === "guard_input" &&
            e.data.ok === true &&
            e.turnId
          ) {
            const t = visible.find((v) => v.turnId === e.turnId);
            if (t) t.reachedGraph = true;
          }
        }
        const targetIndex = visible.findIndex((t) => t.turnId === turnId);
        if (targetIndex < 0) throw new NotFoundError("turn");
        const target = visible[targetIndex];
        const dropped = visible.slice(targetIndex);

        const thread = { configurable: { thread_id: sessionId } };
        const snapshot = await graph.getState(thread);
        const messages =
          (snapshot?.values as { messages?: BaseMessage[] } | undefined)
            ?.messages ?? [];
        const dropIds = new Set(dropped.map((t) => `user-${t.turnId}`));
        let cutAt = messages.findIndex(
          (m) =>
            HumanMessage.isInstance(m) &&
            typeof m.id === "string" &&
            dropIds.has(m.id),
        );
        // Older turns created before tagged message IDs: match by HumanMessage order.
        if (cutAt === -1 && dropped.some((t) => t.reachedGraph)) {
          const keepHumans = visible
            .slice(0, targetIndex)
            .filter((t) => t.reachedGraph).length;
          let seen = 0;
          cutAt = messages.findIndex((m) => {
            if (!HumanMessage.isInstance(m)) return false;
            return seen++ === keepHumans;
          });
        }
        if (cutAt >= 0) {
          const toRemove = messages
            .slice(cutAt)
            .map((m) => m.id)
            .filter(
              (id): id is string => typeof id === "string" && id.length > 0,
            )
            .map((id) => new RemoveMessage({ id }));
          if (toRemove.length > 0)
            await graph.updateState(thread, { messages: toRemove });
        }

        const event = await store.appendEvent(userId, sessionId, {
          type: EVENT.turnRewound,
          data: { turnId },
        });
        feed.emit(sessionId, { kind: "event", event });
        return { turnId, text: target.text, event };
      } finally {
        running.delete(sessionId);
      }
    },

    /** Everything in the chat after `after`, then new events as they happen. */
    async *follow(
      userId: string,
      sessionId: string,
      after: number,
      signal: AbortSignal,
    ): AsyncGenerator<ChatMessage> {
      if (!(await store.getSession(userId, sessionId)))
        throw new NotFoundError();
      // Listen first, so nothing is missed while the log is being read.
      const live = on(feed, sessionId, { signal });
      let last = after;
      try {
        for (;;) {
          const page = await store.listEvents(userId, sessionId, {
            afterSeq: last,
            limit: 500,
          });
          for (const event of page) {
            last = event.seq;
            yield { kind: "event", event };
          }
          if (page.length < 500) break;
        }
        yield { kind: "ready", running: running.has(sessionId), lastSeq: last };
        for await (const [message] of live as AsyncIterable<[LiveEvent]>) {
          if (message.kind === "event") {
            if (message.event.seq <= last) continue; // already sent from the log
            last = message.event.seq;
          }
          yield message;
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        await live.return?.();
      }
    },
  };
}

export type Rox = ReturnType<typeof createRox>;

/** Rox with the real database, GitHub App, Docker and the users' own model keys. */
export function createRoxFromEnv(): Rox {
  const url = agentDatabaseUrl();
  const store = createStore(createDb(url));
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 3000,
  });
  // An idle connection dropped by the server must not crash the process.
  pool.on("error", () => {});
  return createRox({
    store,
    github: githubFromEnv(),
    docker: createDockerClient(),
    models: savedKeyModels(store, need("ENCRYPTION_KEY")),
    // What the model remembers of each chat. scripts/migrate.mjs creates the tables.
    checkpointer: new PostgresSaver(pool, undefined, { schema: "langgraph" }),
  });
}
