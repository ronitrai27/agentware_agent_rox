import assert from "node:assert/strict";
import { test } from "node:test";
import type { CheckId, PlanItem } from "../src/checks";
import { deferred, deferTier2, splitTiers, TIER2_DEFERRED } from "./tiers";

const item = (id: CheckId, applies = true, why?: string): PlanItem => ({
  id,
  title: id,
  area: "quality",
  on: "work",
  applies,
  ...(why ? { why } : {}),
});

test("the work checks split into Tier 1 and Tier 2, keeping plan order", () => {
  const plan = [
    "lint",
    "typecheck",
    "test",
    "build",
    "k6",
    "perf-compare",
    "schemathesis",
    "toxiproxy",
  ].map((id) => item(id as CheckId));
  const { tier1, tier2 } = splitTiers(plan);
  assert.deepEqual(
    tier1.map((i) => i.id),
    ["lint", "typecheck", "test"],
  );
  assert.deepEqual(
    tier2.map((i) => i.id),
    ["build", "k6", "perf-compare", "schemathesis", "toxiproxy"],
  );
});

test("Tier 2 waits for Verify only when a test or type check failed and a fix will run", () => {
  const fail = (id: CheckId) => [{ id, status: "fail" as const }];
  assert.equal(
    deferTier2({ fix: true, installed: true, results: fail("test") }),
    true,
  );
  assert.equal(
    deferTier2({ fix: true, installed: true, results: fail("typecheck") }),
    true,
  );
  // Lint failing does not start a fix, so Tier 2 still runs as the final gate.
  assert.equal(
    deferTier2({ fix: true, installed: true, results: fail("lint") }),
    false,
  );
  // A crashed check is not a failing one: Tier 2 runs as today.
  assert.equal(
    deferTier2({
      fix: true,
      installed: true,
      results: [{ id: "test", status: "error" }],
    }),
    false,
  );
  // No fix will run: nothing else would check Tier 2, so it runs.
  assert.equal(
    deferTier2({ fix: false, installed: true, results: fail("test") }),
    false,
  );
  assert.equal(
    deferTier2({ fix: true, installed: false, results: fail("test") }),
    false,
  );
});

test("a deferred check is skipped with the reason; one that did not apply keeps its own", () => {
  assert.deepEqual(deferred(item("k6")), {
    ...item("k6"),
    applies: false,
    why: TIER2_DEFERRED,
  });
  const notApplying = item(
    "toxiproxy",
    false,
    "no way to run the app is known",
  );
  assert.deepEqual(deferred(notApplying), notApplying);
});
