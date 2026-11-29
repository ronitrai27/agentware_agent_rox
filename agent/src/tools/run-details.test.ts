// biome-ignore-all lint/suspicious/noExplicitAny: the test reads loose JSON tool output
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunEventRow } from "../store/sessions";
import { fakeContext, fakeStore } from "./fakes";
import { roxTools, runTool } from "./index";
import { MAX_RESULT_CHARS } from "./run";
import { patchFiles } from "./run-data";

// Payloads shaped exactly like the pipeline writes them (pipeline/agent/graph.ts, activities.ts).
const at = (seq: number) => new Date(Date.UTC(2026, 10, 28, 10, 0, seq));
const ev = (
  seq: number,
  kind: string,
  step: string,
  title: string,
  status: string | null,
  data?: Record<string, unknown>,
): RunEventRow => ({
  seq,
  at: at(seq),
  step,
  kind,
  title,
  status,
  ms: 100,
  attempt: 1,
  ...(data ? { data } : {}),
});

const PATCH = `diff --git a/apps/api/src/cart.ts b/apps/api/src/cart.ts
--- a/apps/api/src/cart.ts
+++ b/apps/api/src/cart.ts
@@ -40,6 +40,7 @@ export function total(items) {
-  return items.reduce((s, i) => s + i.price, 0);
+  if (!items?.length) return 0;
+  return items.reduce((s, i) => s + i.price * i.qty, 0);
 }`;

const events: RunEventRow[] = [
  ev(1, "step", "checkout", "Checkout", "pass"),
  ev(5, "triage.done", "triage", "1 tests fail 3 of 3 times", null, {
    failing: ["cart > total of empty cart"],
    flaky: [],
  }),
  ev(
    9,
    "findings",
    "investigate",
    "bug_in_code: total() crashes on an empty cart",
    null,
    {
      outcome: "bug_in_code",
      cause: "total() calls reduce on undefined when the cart is empty",
      evidence: [
        {
          path: "apps/api/src/cart.ts",
          quote: "return items.reduce((s, i) => s + i.price, 0);",
        },
      ],
      plan: "Return 0 for an empty cart",
      rejectedQuotes: [],
    },
  ),
  ev(12, "attempt", "fix", "Attempt 1: fixed, 1 files, +2 -1", null, {
    summary: "Guard the empty cart and multiply by quantity",
    patch: PATCH,
  }),
  ev(14, "gate", "verify", "Semgrep (SAST)", "fail", {
    detail:
      "apps/api/src/cart.ts:42 javascript.lang.security.audit.unsafe-eval",
  }),
  ev(15, "check.finished", "semgrep", "Semgrep (SAST)", "fail", {
    summary:
      "1 new finding: detect-eval-with-expression in apps/api/src/cart.ts:42",
    reports: [],
    counts: { findings: 1, existing: 0 },
  }),
  ev(
    16,
    "review",
    "judge",
    "Rejected (judge): the change adds an eval",
    "fail",
  ),
  ev(18, "diagnosis", "diagnose", "high confidence: empty cart", "pass", {
    what: "Checkout fails for empty carts",
    why: "total() reduces over undefined",
    where: "apps/api/src/cart.ts:41",
    kind: "code",
    howToFix: [
      "Return 0 when the cart is empty",
      "Add a test for an empty cart",
    ],
    confidence: "high",
    claims: [{ text: "total() crashes on undefined items", evidence: ["E1"] }],
    evidence: [
      { id: "E1", title: "TypeError: Cannot read properties of undefined" },
    ],
  }),
  ev(
    20,
    "agent.finished",
    "report",
    "gave_up: the judge rejected the fix",
    "fail",
    {
      outcome: "gave_up",
      attempts: 1,
      injections: [],
    },
  ),
  ev(21, "model.call", "fix", "model call", null, { in: 10, out: 5 }),
];

const ctx = () => fakeContext({ store: fakeStore({ events }) });
const call = (name: string, input: unknown) => {
  const def = roxTools.find((t) => t.name === name);
  assert.ok(def, `tool ${name} exists`);
  return runTool(def, input, ctx());
};

test("patchFiles names each file with its changed lines and counts", () => {
  assert.deepEqual(patchFiles(PATCH), [
    { path: "apps/api/src/cart.ts", lines: ["40-46"], added: 2, removed: 1 },
  ]);
});

test("runs_details returns the root cause, files, Semgrep finding, howToFix and judge", async () => {
  const out = await call("runs_details", { run: "run-gave-up" });
  assert.ok(out.ok, JSON.stringify(out));
  const o = (out as { output: Record<string, any> }).output;
  assert.equal(o.run.runId, "run-gave-up");
  assert.equal(
    o.rootCause.investigator.cause,
    "total() calls reduce on undefined when the cart is empty",
  );
  assert.equal(
    o.rootCause.investigator.evidenceCheckedInCode[0].path,
    "apps/api/src/cart.ts",
  );
  assert.deepEqual(o.rootCause.diagnosis.howToFix, [
    "Return 0 when the cart is empty",
    "Add a test for an empty cart",
  ]);
  assert.deepEqual(o.rootCause.diagnosis.claims[0].evidence, ["E1"]);
  assert.equal(o.changes[0].files[0].path, "apps/api/src/cart.ts");
  assert.ok(o.changes[0].patchExcerpt.includes("items?.length"));
  const semgrep = o.checks.find((c: any) => c.check === "semgrep");
  assert.match(
    semgrep.summary,
    /detect-eval-with-expression in apps\/api\/src\/cart.ts:42/,
  );
  assert.equal(o.proof.judge[0].verdict, "rejected");
  assert.match(o.proof.gates[0].detail, /unsafe-eval/);
  assert.equal(o.ending.data.outcome, "gave_up");
  assert.ok(o.gaps.includes("No pull request was opened."));
  // Model and tool call traces are never part of the record.
  assert.ok(!JSON.stringify(o).includes("model call"));
});

test("runs_details stays under the result cut and says what a bare run lacks", async () => {
  const out = await runTool(
    roxTools.find((t) => t.name === "runs_details") as never,
    { run: "run-fixed" },
    fakeContext({
      store: fakeStore({ events: [ev(1, "step", "x", "x", "pass")] }),
    }),
  );
  assert.ok(out.ok);
  const o = (out as { output: Record<string, any> }).output;
  assert.ok(o.gaps.some((g: string) => /No root cause was recorded/.test(g)));
  assert.ok(o.gaps.some((g: string) => /Semgrep did not run/.test(g)));
  assert.ok(JSON.stringify(o).length < MAX_RESULT_CHARS);
});

test("runs_get carries the data of steps that found something", async () => {
  const out = await call("runs_get", { run: "run-gave-up", steps: 60 });
  assert.ok(out.ok);
  const steps = (out as { output: { steps: any[] } }).output.steps;
  const diag = steps.find((s) => s.kind === "diagnosis");
  assert.equal(diag.data.where, "apps/api/src/cart.ts:41");
  const attempt = steps.find((s) => s.kind === "attempt");
  assert.deepEqual(attempt.data, {
    summary: "Guard the empty cart and multiply by quantity",
  });
});

test("run tools work without a runId: latest by default, or the newest run of a PR", async () => {
  const noArgs = await call("runs_get", {});
  assert.ok(noArgs.ok, JSON.stringify(noArgs));
  const byPr = await call("runs_get", { pr: 12 });
  assert.ok(byPr.ok);
  assert.equal((byPr as { output: any }).output.run.runId, "run-live");
  const details = await call("runs_details", {});
  assert.ok(details.ok);
  assert.ok((details as { output: any }).output.run.runId);
  const none = await call("runs_details", { pr: 999 });
  assert.equal(none.ok, false);
  assert.match(
    (none as { error: { message: string } }).error.message,
    /no run about pull request #999/,
  );
});
