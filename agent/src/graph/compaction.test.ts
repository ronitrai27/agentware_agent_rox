import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { Store } from "../store/sessions";
import {
  COMPACTION_EVENT,
  type Compaction,
  compactOnce,
  contextFor,
  FOLD_TURNS,
  KEEP_TURNS,
  keepIndex,
  OLD_TOOL_CHARS,
  scheduleCompaction,
} from "./compaction";

/** n human turns, each with several agent messages: AI tool call, result, AI tool call, result, answer. */
function chat(n: number, toolChars = 100): BaseMessage[] {
  const out: BaseMessage[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(new HumanMessage({ id: `user-${i}`, content: `question ${i}` }));
    for (const j of [1, 2]) {
      out.push(
        new AIMessage({
          id: `ai-${i}-${j}`,
          content: "",
          tool_calls: [{ id: `call-${i}-${j}`, name: "runs_query", args: {} }],
        }),
      );
      out.push(
        new ToolMessage({
          id: `tool-${i}-${j}`,
          tool_call_id: `call-${i}-${j}`,
          name: "runs_query",
          content: `run-${i} ${"x".repeat(toolChars)}`,
        }),
      );
    }
    out.push(new AIMessage({ id: `ai-${i}-end`, content: `answer ${i}` }));
  }
  return out;
}
const PER_TURN = 6;

function memStore() {
  const events: {
    type: string;
    data: Record<string, unknown>;
    turnId: string | null;
  }[] = [];
  const store = {
    latestEventOfType: async (_u: string, _s: string, type: string) => {
      const e = [...events].reverse().find((x) => x.type === type);
      return e ? { data: e.data } : null;
    },
    appendEvent: async (
      _u: string,
      _s: string,
      e: {
        type: string;
        data?: Record<string, unknown>;
        turnId?: string | null;
      },
    ) => {
      events.push({
        type: e.type,
        data: e.data ?? {},
        turnId: e.turnId ?? null,
      });
      return e;
    },
  } as unknown as Store;
  return { store, events };
}

const deps = (
  store: Store,
  n: number,
  summarize: (p: string, part: string) => Promise<string>,
) => ({
  store,
  userId: "u",
  sessionId: "s",
  turnId: `t-${n}`,
  messages: async () => chat(n),
  summarize,
});

test("keepIndex counts human messages only, however many agent messages a turn has", () => {
  assert.equal(keepIndex(chat(6)), (6 - KEEP_TURNS) * PER_TURN);
  assert.equal(chat(6)[keepIndex(chat(6))]?.id, "user-3");
  assert.equal(keepIndex(chat(3)), 0);
});

test("contextFor without a summary sends everything, with old tool results cut", () => {
  const m = chat(5, OLD_TOOL_CHARS * 3);
  const { messages, summary } = contextFor(m, null);
  assert.equal(summary, null);
  assert.equal(messages.length, m.length);
  const first = messages[2] as ToolMessage;
  assert.ok(String(first.content).length < OLD_TOOL_CHARS + 200);
  assert.equal(first.tool_call_id, "call-1-1"); // pairing kept
  const latest = messages.at(-2) as ToolMessage;
  assert.equal(String(latest.content).length, OLD_TOOL_CHARS * 3 + 6);
});

test("contextFor with a summary starts at its boundary, on a human message", () => {
  const m = chat(8);
  const c: Compaction = {
    summary: "- run-1 failed",
    keepFromId: "user-5",
    coveredTurns: 4,
  };
  const { messages, summary } = contextFor(m, c);
  assert.equal(summary, "- run-1 failed");
  assert.equal(messages[0]?.id, "user-5");
  assert.equal(messages.length, 4 * PER_TURN);
});

test("a summary whose boundary was rewound away is ignored", () => {
  const m = chat(3);
  const c: Compaction = {
    summary: "stale",
    keepFromId: "user-9",
    coveredTurns: 4,
  };
  const { messages, summary } = contextFor(m, c);
  assert.equal(summary, null);
  assert.equal(messages.length, m.length);
});

test("Groq is called once per FOLD_TURNS human turns, not after every turn", async () => {
  const { store, events } = memStore();
  const calls: string[] = [];
  const summarize = async (prev: string, part: string) => {
    calls.push(part);
    return `${prev}\n- folded ${calls.length}`.trim();
  };
  // Simulate a session: compaction is scheduled after every human turn.
  for (let n = 1; n <= 16; n++) await compactOnce(deps(store, n, summarize));
  // First fold at turn KEEP+FOLD = 8 (turns 1-4), next at 12 (5-8), then 16 (9-12).
  assert.equal(calls.length, 3);
  assert.equal(FOLD_TURNS, 4);
  assert.match(calls[0] as string, /USER: question 1/);
  assert.match(calls[0] as string, /USER: question 4/);
  assert.doesNotMatch(calls[0] as string, /question 5/);
  assert.match(calls[1] as string, /USER: question 5/);
  assert.doesNotMatch(calls[1] as string, /question 4\b/);
  const last = events.at(-1)?.data as Record<string, unknown>;
  assert.equal(last.keepFromId, "user-13");
  assert.equal(last.coveredTurns, 12);
  assert.ok(
    events.every((e) => e.type === COMPACTION_EVENT && e.turnId === null),
  );
  // The model then reads: summary + turns 13-16.
  const ctx = contextFor(chat(16), last as unknown as Compaction);
  assert.equal(ctx.messages[0]?.id, "user-13");
  assert.match(ctx.summary ?? "", /folded 3/);
});

test("a failed or empty Groq answer never replaces the summary", async () => {
  const { store, events } = memStore();
  assert.equal(await compactOnce(deps(store, 8, async () => "  ")), null);
  await assert.rejects(
    compactOnce(
      deps(store, 8, async () => {
        throw new Error("groq down");
      }),
    ),
  );
  assert.equal(events.length, 0);
});

test("scheduleCompaction returns at once and never throws", async () => {
  const { store, events } = memStore();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const t0 = Date.now();
  scheduleCompaction({
    ...deps(store, 8, async () => "- bg"),
    sessionId: "s-bg",
    messages: async () => {
      await gate; // a slow read: the caller must not wait for it
      return chat(8);
    },
  });
  assert.ok(Date.now() - t0 < 50);
  assert.equal(events.length, 0);
  release();
  for (let i = 0; i < 50 && !events.length; i++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(events.length, 1);
  // A failing job is logged, never thrown.
  scheduleCompaction({
    ...deps(store, 8, async () => {
      throw new Error("groq down");
    }),
    sessionId: "s-bg2",
  });
  await new Promise((r) => setTimeout(r, 20));
});
