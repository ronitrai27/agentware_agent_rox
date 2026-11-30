// A near-miss argument from the model must never cost a failed step: tools take the same window
// words, bad optional fields are dropped with a note, and LangChain never rejects a call first.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolMessage } from "@langchain/core/messages";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { z } from "zod";
import { DEFAULT_LIMITS } from "../graph/events";
import { defineTool } from "./define";
import { fakeContext } from "./fakes";
import { langchainTools, roxTools } from "./index";
import { repoInfo } from "./repo";
import { runTool } from "./run";
import { runsQuery } from "./runs";
import { resolveWindow } from "./window";

test("the model sees the exact same schema for every tool", () => {
  for (const [i, def] of roxTools.entries())
    assert.deepEqual(
      toJsonSchema(langchainTools[i].schema as never),
      toJsonSchema(def.input as never),
      def.name,
    );
});

test("today, 24h and dates are read in the user's zone; unknown words fall back with a note", () => {
  const tz = "Asia/Kolkata";
  assert.match(resolveWindow("today", tz, "7d").label, /^today, since/);
  assert.match(resolveWindow("24h", tz, "7d").label, /^last 24h/);
  assert.match(resolveWindow("1 day", tz, "7d").label, /^last 24h/);
  assert.equal(resolveWindow("all", tz, "7d").since, undefined);
  assert.equal(
    resolveWindow("2026-11-29", tz, "7d").since?.toISOString(),
    "2026-11-28T18:30:00.000Z",
  );
  const odd = resolveWindow("fortnight-ish", tz, "7d");
  assert.match(odd.label, /^last 7d/);
  assert.match(odd.note ?? "", /not understood/);
  assert.equal(resolveWindow(undefined, tz, "30d").note, undefined);
});

test("runs_query takes since: today", async () => {
  const out = await runTool(runsQuery, { since: "today" }, fakeContext());
  assert.equal(out.ok, true);
});

test("repo_info takes window: today", async () => {
  const out = await runTool(repoInfo, { window: "today" }, fakeContext());
  assert.equal(out.ok, true, JSON.stringify(out));
  if (out.ok)
    assert.match(
      (out.output as { activity: { window: string } }).activity.window,
      /^today/,
    );
});

test("a bad optional argument is dropped and named, not failed", async () => {
  const out = await runTool(
    runsQuery,
    { since: "7d", result: ["merged"], limit: 500 },
    fakeContext(),
  );
  assert.equal(out.ok, true);
  if (out.ok) {
    const ignored = (out.output as { ignoredArguments: string[] })
      .ignoredArguments;
    assert.equal(ignored.length, 2);
    assert.match(ignored.join(" "), /'result'/);
    assert.match(ignored.join(" "), /'limit'/);
  }
});

test("a bad required argument still fails with the reason", async () => {
  const strict = defineTool({
    name: "demo_need",
    group: "demo",
    description: "Needs a text, for tests of argument repair.",
    input: z.object({ text: z.string().min(1), n: z.number().optional() }),
    risk: "read",
    timeoutMs: 200,
    title: () => "Need",
    run: async () => "ran",
  });
  const out = await runTool(strict, { text: 5, n: "x" }, fakeContext());
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.error.kind, "invalid_input");
});

test("through LangChain, a bad argument reaches the runner and the step succeeds", async () => {
  const i = roxTools.indexOf(runsQuery as never);
  const turn = {
    ...fakeContext(),
    limits: DEFAULT_LIMITS,
    toolCalls: 0,
    outputCap: 1000,
    spentUsd: 0,
    pendingUsd: 0,
    reserve: async () => ({ ok: true, leftUsd: 1 }),
  };
  const message = (await langchainTools[i].invoke(
    {
      type: "tool_call",
      id: "call_1",
      name: "runs_query",
      args: { since: "today", result: ["merged"] },
    },
    { context: { turn } } as never,
  )) as ToolMessage;
  assert.equal(message.status, "success", String(message.content));
  assert.match(String(message.content), /ignoredArguments/);
  assert.match(String(message.content), /"window":"today/);
});
