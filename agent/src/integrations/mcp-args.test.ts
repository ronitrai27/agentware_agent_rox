import assert from "node:assert/strict";
import { test } from "node:test";
import { argumentList, checkArgs, firstLine, isInputError } from "./mcp-args";

// Shaped like a live MCP tool schema (Sentry's search_issues, as its server sends it).
const schema = {
  type: "object",
  properties: {
    query: { type: "string", default: "is:unresolved" },
    sort: { type: "string", enum: ["date", "freq", "new", "user"] },
    regionUrl: { anyOf: [{ type: "string" }, { type: "null" }] },
    limit: { type: "number", minimum: 1, maximum: 100 },
    period: { type: "string", enum: ["1h", "24h", "7d", "14d", "30d", "90d"] },
    includeExplanation: { type: "boolean" },
  },
};

test("certain near-misses are fixed and reported", () => {
  const out = checkArgs(schema, {
    query: "is:unresolved",
    sort: "FREQ",
    period: "1d",
    limit: "500",
    includeExplanation: "true",
    regionUrl: null,
  });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.deepEqual(out.args, {
      query: "is:unresolved",
      sort: "freq",
      period: "24h",
      limit: 100,
      includeExplanation: true,
      regionUrl: null,
    });
    assert.equal(out.fixes.length, 4);
  }
});

test("a bad optional value that cannot be fixed is left out", () => {
  const out = checkArgs(schema, { period: "2d" });
  assert.equal(out.ok, true);
  if (out.ok) {
    assert.equal("period" in out.args, false);
    assert.match(out.fixes[0], /left out 'period'.*one of 1h, 24h/);
  }
});

test("a bad or missing required value is an error naming the field", () => {
  const strict = { ...schema, required: ["sort", "query"] };
  const out = checkArgs(strict, { sort: "loudest" });
  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.match(
      out.problems.join(" "),
      /'sort' was "loudest"; it must be one of date/,
    );
    assert.match(out.problems.join(" "), /'query' is required/);
  }
});

test("unknown arguments are dropped only when the schema forbids extras", () => {
  const open = checkArgs(schema, { extra: 1 });
  assert.equal(open.ok && "extra" in open.args, true);
  const closed = checkArgs(
    { ...schema, additionalProperties: false },
    { extra: 1 },
  );
  assert.equal(closed.ok && "extra" in closed.args, false);
});

test("errors keep the line that matters, not the stack", () => {
  const raw = `Error invoking tool 'search_issues' with kwargs {"period":"1d"} with error: Error: Received tool input did not match expected schema
    at DynamicStructuredTool.call (chunk.js:1:2)
    at async ToolNode.run (chunk.js:3:4)
 Please fix the error and try again.`;
  assert.equal(
    firstLine(raw),
    "Received tool input did not match expected schema",
  );
  assert.equal(isInputError(raw), true);
  assert.equal(isInputError("Sentry returned 502"), false);
  assert.match(argumentList(schema), /- period: one of 1h, 24h, 7d/);
});
