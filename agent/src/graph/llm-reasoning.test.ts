// Live check: which models really return reasoning, and does each one still work through Rox's
// own model factory (createChatModel) with a tool bound? Calls the real providers, so it runs
// only when the key is set (OPENAI_API_KEY / ANTHROPIC_API_KEY) and is skipped otherwise.
//   tsx --test src/graph/llm-reasoning.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import { REASONING_EFFORT, supportsReasoning } from "../../../src/lib/models";
import { createChatModel } from "./llm";

const add = tool(async ({ a, b }) => String(a + b), {
  name: "add",
  description: "Add two numbers",
  schema: z.object({ a: z.number(), b: z.number() }),
});

// Needs a little thought on purpose: Claude's adaptive thinking skips thinking on a trivial ask.
const PROMPT =
  "Caps cost 7 with a 3-for-2 deal; goggles cost 12. Work out what 4 caps cost after the deal, then use the add tool to add that to the price of 2 goggles.";

const reasoningOf = (m: BaseMessage) =>
  (m.contentBlocks ?? [])
    .filter((b) => b.type === "reasoning")
    .map((b) => String((b as { reasoning?: unknown }).reasoning ?? ""))
    .join("")
    .trim();

/** The model with reasoning switched ON whatever the flag says: can it reason at all? */
function forcedReasoning(id: string) {
  if (id.startsWith("claude"))
    return new ChatAnthropic({
      model: id,
      apiKey: process.env.ANTHROPIC_API_KEY,
      maxTokens: 3000,
      maxRetries: 0,
      thinking: { type: "adaptive", display: "summarized" },
      invocationKwargs: { output_config: { effort: REASONING_EFFORT } },
    } as ConstructorParameters<typeof ChatAnthropic>[0]);
  return new ChatOpenAI({
    model: id,
    apiKey: process.env.OPENAI_API_KEY,
    maxTokens: 1500,
    maxRetries: 0,
    useResponsesApi: true,
    reasoning: { effort: REASONING_EFFORT, summary: "auto" },
  });
}

const CASES = [
  { id: "gpt-4.1-mini", key: "OPENAI_API_KEY" },
  { id: "claude-sonnet-5-5", key: "ANTHROPIC_API_KEY" },
] as const;

for (const c of CASES) {
  const skip = process.env[c.key] ? false : `${c.key} is not set`;

  test(`${c.id}: can it return reasoning? (forced on)`, { skip }, async () => {
    const reply = await forcedReasoning(c.id).bindTools([add]).invoke(PROMPT);
    const text = reasoningOf(reply);
    console.log(
      `  ${c.id}: reasoning ${text ? `YES (${text.length} chars): ${text.slice(0, 120).replace(/\s+/g, " ")}` : "NO"}; flag in models.ts: ${supportsReasoning(c.id)}`,
    );
    assert.ok(reply.tool_calls?.length, "it should still call the tool");
  });

  test(
    `${c.id}: works through Rox's createChatModel with a tool`,
    { skip },
    async () => {
      const model = createChatModel(c.id, process.env[c.key] as string, {
        maxOutputTokens: 3000,
      });
      const reply = await model.bindTools?.([add]).invoke(PROMPT);
      assert.ok(reply, "no reply");
      assert.equal(reply.tool_calls?.[0]?.name, "add");
      const text = reasoningOf(reply);
      console.log(
        `  ${c.id} via createChatModel: OK, tool called, reasoning shown: ${text ? "yes" : "no"}`,
      );
      // When the flag is on, the reasoning must actually reach Rox.
      if (supportsReasoning(c.id))
        assert.ok(text, `${c.id} is flagged reasoning: true but returned none`);
    },
  );
}
