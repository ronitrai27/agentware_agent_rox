// Which checks run before the fix agent, and which wait for Verify. Pure and type-only imports,
// because workflow code runs in Temporal's deterministic sandbox (no node:fs).
//
//   Tier 1  lint, TypeScript, tests (+ the read-only security scans, in parallel): the fast signal
//   Tier 2  build, k6, performance against the base, Schemathesis, Toxiproxy: slow, and Verify
//           runs every one of them again on the fixed code (gates.ts verify + service-gates.ts)
import type { CheckId, CheckResult, PlanItem } from "../src/checks";

const TIER2: ReadonlySet<CheckId> = new Set<CheckId>([
  "build",
  "k6",
  "perf-compare",
  "schemathesis",
  "toxiproxy",
]);

export const isTier2 = (id: CheckId) => TIER2.has(id);

export const TIER2_DEFERRED =
  "tests or types failed; Verify runs this on the fix";

export const INCIDENT_CHECKS_SKIPPED =
  "Checks skipped before the fix: an incident run already has its failure from production; Verify checks the fix";

/** Tier 1 and Tier 2 of the checks that run on the installed copy, in plan order. */
export function splitTiers<T extends Pick<PlanItem, "id">>(items: T[]) {
  return {
    tier1: items.filter((i) => !isTier2(i.id)),
    tier2: items.filter((i) => isTier2(i.id)),
  };
}

/**
 * True when the fix agent will run because of Tier 1: the same rule as the workflow's `fixing`
 * for a pull request (a failing test or type check, the fix enabled, dependencies installed).
 * Then Tier 2 waits for Verify instead of running on code that is known to be broken.
 */
export function deferTier2(o: {
  fix: boolean;
  installed: boolean;
  results: Pick<CheckResult, "id" | "status">[];
}): boolean {
  return (
    o.fix &&
    o.installed &&
    o.results.some(
      (r) => (r.id === "test" || r.id === "typecheck") && r.status === "fail",
    )
  );
}

/** A Tier 2 item that waits for Verify: it is shown as skipped, with the reason. */
export function deferred<T extends Pick<PlanItem, "applies" | "why">>(
  item: T,
): T {
  return item.applies ? { ...item, applies: false, why: TIER2_DEFERRED } : item;
}
