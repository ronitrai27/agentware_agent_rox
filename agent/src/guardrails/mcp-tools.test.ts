import assert from "node:assert/strict";
import { test } from "node:test";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { plainObjectSchemas } from "./mcp-tools";

const tool = (name: string, schema: unknown) =>
  ({ name, schema }) as unknown as StructuredToolInterface;

test("a top-level anyOf (Better Stack's documentation tool) becomes a plain object schema", () => {
  const docs = tool("documentation", {
    type: "object",
    properties: { query: { type: "string" }, page: { type: "string" } },
    required: [],
    anyOf: [{ required: ["query"] }, { required: ["page"] }],
  });
  const fine = tool("monitors", {
    type: "object",
    properties: { team: { type: "string" } },
  });
  const before = fine.schema;
  assert.deepEqual(plainObjectSchemas([docs, fine]), ["documentation"]);
  assert.deepEqual(docs.schema, {
    type: "object",
    properties: { query: { type: "string" }, page: { type: "string" } },
    required: [],
  });
  assert.equal(fine.schema, before); // untouched
});

test("a schema without type object gets one, and zod schemas are left alone", () => {
  const bare = tool("bare", { oneOf: [{ type: "object" }] });
  const zod = tool("zod", { safeParse: () => ({}), anyOf: [] });
  assert.deepEqual(plainObjectSchemas([bare, zod]), ["bare"]);
  assert.deepEqual(bare.schema, { type: "object", properties: {} });
});
