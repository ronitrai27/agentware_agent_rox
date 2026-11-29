// What the models may cost, and which model runs. Both come from the user's settings for every run:
// the sub-agent model chosen in the setup guide (with their own key), and what is left of their
// day budget (Settings > Agent). Every call is priced from its real token usage and written to the
// trace, and the total is rebuilt from the trace after a crash, so a restart never resets it.
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";
import { priceOf } from "../../src/lib/models";
import { emit, readEvents } from "../src/events";
import type { Decide } from "./decisions";

/** The run's model, built in the worker from the user's saved key. Never passed through Temporal. */
export type RunModels = {
  /** The provider's model id, e.g. "gpt-6-luna". */
  modelId: string;
  /** A fresh chat model with this output limit. */
  llm: (maxTokens: number) => BaseChatModel;
  /** The Decisions API (always gpt-6-luna). */
  decide: Decide;
};

export class BudgetError extends Error {}

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  input_token_details?: { cache_read?: number };
};

export const HARD_KILL_USD = 1;

export class Spend {
  usd = 0;
  calls = 0;
  tokens = 0;
  /** Total cost across every step of this run (including security hunt + fix). */
  totalUsd = 0;
  private constructor(
    readonly run: string,
    /** The user's Max per run budget (Settings > Agent). */
    readonly limit: number,
    readonly models: RunModels,
  ) {}

  get modelId() {
    return this.models.modelId;
  }

  /** Effective kill threshold: any run cost above $1 (or the configured cap) kills the run. */
  private get killAt() {
    return Math.min(this.limit, HARD_KILL_USD);
  }

  /** The model for one call: the run's model, never one chosen in code. */
  llm(maxTokens: number) {
    return this.models.llm(maxTokens);
  }

  static async load(
    run: string,
    leftUsd: number,
    models: RunModels,
    only: (step: string) => boolean = (s) => !s.startsWith("hunt"),
  ): Promise<Spend> {
    const spend = new Spend(run, leftUsd, models);
    for (const e of await readEvents(run))
      if (e.kind === "model.call") {
        const d = e.data ?? {};
        spend.totalUsd += Number(d.usd ?? 0);
        if (only(e.step)) spend.add(d);
      }
    return spend;
  }

  private add(d: Record<string, unknown>) {
    this.usd += Number(d.usd ?? 0);
    this.tokens += Number(d.in ?? 0) + Number(d.out ?? 0);
    this.calls++;
  }

  /** Called before every model call. */
  check() {
    if (this.totalUsd > this.killAt)
      throw new BudgetError(
        `run cost ($${this.totalUsd.toFixed(4)}) went above $${this.killAt.toFixed(2)} USD`,
      );
  }

  async record(step: string, usage: Usage, ms: number) {
    const model = this.modelId;
    const price = priceOf(model);
    const cached = usage.input_token_details?.cache_read ?? 0;
    // Cached input is priced as full input: the cap stops early rather than late.
    const usd =
      (usage.input_tokens * price.input + usage.output_tokens * price.output) /
      1e6;
    const data = {
      model,
      in: usage.input_tokens,
      cached,
      out: usage.output_tokens,
      usd: Number(usd.toFixed(6)),
    };
    this.add(data);
    this.totalUsd += data.usd;
    await emit(this.run, {
      step,
      kind: "model.call",
      title: `${model}: ${data.in} in (${cached} cached), ${data.out} out`,
      ms,
      data,
    });
    if (this.totalUsd > this.killAt)
      throw new BudgetError(
        `run cost ($${this.totalUsd.toFixed(4)}) went above $${this.killAt.toFixed(2)} USD`,
      );
  }
}

/**
 * Stands in for the model when an agent is built. It is never called: the Ledger middleware
 * swaps in the run's own model (Spend.llm) before every call.
 */
export const placeholder = () =>
  new ChatOpenAI({ model: "set-per-run", apiKey: "set-per-run" });
